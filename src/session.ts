/**
 * @description Lets several clients share PGlite's single session: a loopback proxy in front of the
 * socket server that gives the session to one client at a time, and hands it over only when that
 * client is idle: every request answered, no transaction open, no extended-protocol batch half
 * sent. Without it, two connections' protocol messages interleave in the one session and get mixed
 * up.
 */

import { randomInt } from 'node:crypto'
import { connect, createServer } from 'node:net'
import type { Socket } from 'node:net'

import { guarded } from './copy.js'
import type { SessionGate } from './gate.js'
import {
	BATCH_MESSAGES,
	cancelledReplies,
	messageTypes,
	REQUESTS,
	scanMessages,
} from './protocol.js'

/** @description Startup codes that are not a startup message. */
const SSL_REQUEST = 80_877_103
const GSSENC_REQUEST = 80_877_104
const CANCEL_REQUEST = 80_877_102

/** @description Cancels a client's requests that are still waiting for their turn, by backend key. */
type Cancellers = Map<string, () => void>

/**
 * @description Joins one client to its own connection to the socket server, and holds the gate from
 * the client's first unsent byte until the client is idle again.
 */
function proxySession(
	client: Socket,
	upstream: Socket,
	gate: SessionGate,
	cancellers: Cancellers,
	processId: number,
): void {
	const turn = {}
	// PGlite gives every connection the same backend key; this one tells the clients apart.
	const secretKey = randomInt(2 ** 31)
	const key = `${String(processId)}:${String(secretKey)}`
	// Server bytes before the first ReadyForQuery, held until whole so BackendKeyData can be rewritten.
	let reply: Buffer | undefined = Buffer.alloc(0)
	const queued: Buffer[] = []
	let startup: Buffer | undefined = Buffer.alloc(0)
	let holding = false
	let requesting = false
	let closed = false
	// Requests sent whose ReadyForQuery has not come back, and the last transaction status.
	let awaiting = 0
	let batchOpen = false
	let status = 'I'
	// Bytes of a client message not yet complete: messages are forwarded whole, after the guard.
	let partial: Buffer = Buffer.alloc(0)
	const received = scanMessages((type, first) => {
		if (type === 'Z') {
			awaiting = Math.max(awaiting - 1, 0)
			status = first === undefined ? 'I' : String.fromCodePoint(first)
		}
	})

	const maybeRelease = (): void => {
		const idle =
			awaiting === 0 &&
			status === 'I' &&
			!batchOpen &&
			startup === undefined &&
			partial.length === 0 &&
			queued.length === 0
		if (holding && idle) {
			holding = false
			gate.release(turn)
		}
	}

	// A running statement can't be cancelled: PGlite blocks the process while it runs. Requests still
	// waiting for their turn can, as long as no extended-protocol batch is half sent.
	cancellers.set(key, () => {
		if (holding || !requesting || batchOpen || partial.length > 0 || startup !== undefined) {
			return
		}
		const types = queued.splice(0).flatMap((chunk) => messageTypes(chunk))
		requesting = false
		gate.release(turn)
		awaiting = 0
		client.write(cancelledReplies(types))
	})

	/** @description Forwards the server's bytes, with this session's key in BackendKeyData. */
	const toClient = (chunk: Buffer): void => {
		if (reply === undefined) {
			client.write(chunk)
			return
		}
		const pending = Buffer.concat([reply, chunk])
		let offset = 0
		while (
			reply !== undefined &&
			pending.length - offset >= 5 &&
			pending.length - offset >= 1 + pending.readInt32BE(offset + 1)
		) {
			const type = String.fromCodePoint(pending[offset] ?? 0)
			if (type === 'K' && pending.readInt32BE(offset + 1) === 12) {
				pending.writeInt32BE(processId, offset + 5)
				pending.writeInt32BE(secretKey, offset + 9)
			}
			offset += 1 + pending.readInt32BE(offset + 1)
			if (type === 'Z') {
				reply = undefined
			}
		}
		client.write(pending.subarray(0, offset))
		if (reply === undefined) {
			client.write(pending.subarray(offset))
		} else {
			reply = pending.subarray(offset)
		}
	}

	const forward = (chunk: Buffer): void => {
		if (holding) {
			upstream.write(chunk)
			return
		}
		queued.push(chunk)
		if (requesting) {
			return
		}
		requesting = true
		void gate.acquire(turn).then(() => {
			requesting = false
			if (closed) {
				gate.release(turn)
				return
			}
			holding = true
			for (const chunkInLine of queued.splice(0)) {
				upstream.write(chunkInLine)
			}
			maybeRelease()
		})
	}

	const typed = (chunk: Buffer): void => {
		const pending = partial.length === 0 ? chunk : Buffer.concat([partial, chunk])
		const complete: Buffer[] = []
		let offset = 0
		while (
			pending.length - offset >= 5 &&
			pending.length - offset >= 1 + pending.readInt32BE(offset + 1)
		) {
			const end = offset + 1 + pending.readInt32BE(offset + 1)
			const type = String.fromCodePoint(pending[offset] ?? 0)
			if (REQUESTS.has(type)) {
				awaiting += 1
				batchOpen = false
			} else if (BATCH_MESSAGES.has(type)) {
				batchOpen = true
			}
			complete.push(guarded(type, pending.subarray(offset, end)))
			offset = end
		}
		partial = pending.subarray(offset)
		if (complete.length > 0) {
			forward(Buffer.concat(complete))
		}
	}

	// Untyped messages come first: SSL and GSS requests are refused here (the URL says
	// sslmode=disable), a cancel request is not supported, and the startup message is one request.
	const beforeStartup = (chunk: Buffer): void => {
		let pending = Buffer.concat([startup ?? Buffer.alloc(0), chunk])
		while (startup !== undefined && pending.length >= 8) {
			const length = pending.readInt32BE(0)
			const code = pending.readInt32BE(4)
			if (code === SSL_REQUEST || code === GSSENC_REQUEST) {
				client.write('N')
				pending = pending.subarray(8)
			} else if (code === CANCEL_REQUEST) {
				if (pending.length < 16) {
					break
				}
				// Postgres answers a cancel request with nothing and closes its connection.
				cancellers.get(`${String(pending.readInt32BE(8))}:${String(pending.readInt32BE(12))}`)?.()
				client.destroy()
				return
			} else if (pending.length < length) {
				break
			} else {
				startup = undefined
				awaiting += 1
				forward(pending.subarray(0, length))
				pending = pending.subarray(length)
				if (pending.length > 0) {
					typed(pending)
				}
				return
			}
		}
		startup = pending
	}

	client.setNoDelay(true)
	upstream.setNoDelay(true)
	client.on('data', (chunk: Buffer) => {
		if (startup === undefined) {
			typed(chunk)
		} else {
			beforeStartup(chunk)
		}
	})
	upstream.on('data', (chunk: Buffer) => {
		toClient(chunk)
		received.push(chunk)
		maybeRelease()
	})
	client.on('close', () => {
		upstream.end()
	})
	client.on('error', () => {
		upstream.destroy()
	})
	upstream.on('error', () => {
		client.destroy()
	})
	// The socket server rolls back a transaction its client left open when the connection closes.
	upstream.on('close', () => {
		cancellers.delete(key)
		closed = true
		holding = false
		client.destroy()
		gate.release(turn)
	})
}

/** @description The proxy: listening on loopback, forwarding each client to the socket server. */
export type SessionProxy = {
	/** @description `127.0.0.1:<port>`. */
	readonly address: string
	/** @description Disconnects every client and stops listening. */
	readonly close: () => Promise<void>
}

/** @description Starts the proxy on `127.0.0.1` with an OS-assigned port. */
export async function startSessionProxy(
	upstreamAddress: { readonly host: string; readonly port: number },
	gate: SessionGate,
): Promise<SessionProxy> {
	const sockets = new Set<Socket>()
	const cancellers: Cancellers = new Map()
	let processId = 0
	const track = (socket: Socket): void => {
		sockets.add(socket)
		socket.once('close', () => {
			sockets.delete(socket)
		})
	}
	const server = createServer((client) => {
		const upstream = connect(upstreamAddress)
		track(client)
		track(upstream)
		processId += 1
		proxySession(client, upstream, gate, cancellers, processId)
	})
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject)
		server.listen(0, '127.0.0.1', () => {
			server.off('error', reject)
			resolve()
		})
	})
	const address = server.address()
	if (address === null || typeof address === 'string') {
		server.close()
		throw new Error('The session proxy has no TCP address.')
	}
	return {
		address: `127.0.0.1:${String(address.port)}`,
		close: async () =>
			new Promise<void>((resolve) => {
				for (const socket of sockets) {
					socket.destroy()
				}
				server.close(() => {
					resolve()
				})
			}),
	}
}
