/**
 * @description A bare Postgres wire-protocol client for tests, for what `pg` can't send without
 * extra packages (COPY, hand-built extended-protocol batches).
 */

import { connect } from 'node:net'
import type { Socket } from 'node:net'

export type Message = { readonly type: string; readonly body: Buffer }

/** @description One typed frontend message. */
export function frame(type: string, body: Buffer | string = Buffer.alloc(0)): Buffer {
	const content = typeof body === 'string' ? Buffer.from(body) : body
	const header = Buffer.alloc(5)
	header.write(type, 0)
	header.writeInt32BE(content.length + 4, 1)
	return Buffer.concat([header, content])
}

/**
 * @description A bare wire-protocol client, for what `pg` can't send without extra packages (COPY):
 * it writes raw messages and collects the backend's replies up to each ReadyForQuery.
 */
export async function wireClient(url: string) {
	const { hostname, port } = new URL(url)
	const socket: Socket = connect({ host: hostname, port: Number(port) })
	await new Promise<void>((resolve, reject) => {
		socket.once('connect', resolve)
		socket.once('error', reject)
	})
	let buffer = Buffer.alloc(0)
	let collected: Message[] = []
	let done: ((messages: Message[]) => void) | undefined
	socket.on('data', (chunk: Buffer) => {
		buffer = Buffer.concat([buffer, chunk])
		while (buffer.length >= 5 && buffer.length >= 1 + buffer.readInt32BE(1)) {
			const length = 1 + buffer.readInt32BE(1)
			const message = {
				type: String.fromCodePoint(buffer[0] ?? 0),
				body: buffer.subarray(5, length),
			}
			buffer = buffer.subarray(length)
			collected.push(message)
			// ReadyForQuery ends a request; CopyInResponse hands the turn to the client to send rows.
			if ((message.type === 'Z' || message.type === 'G') && done !== undefined) {
				const finished = done
				done = undefined
				const messages = collected
				collected = []
				finished(messages)
			}
		}
	})
	/** @description Sends `bytes` and resolves with the replies up to ReadyForQuery or CopyInResponse. */
	const send = async (...bytes: Buffer[]): Promise<Message[]> =>
		new Promise<Message[]>((resolve) => {
			done = resolve
			socket.write(Buffer.concat(bytes))
		})
	const parameters = Buffer.from('user\0postgres\0database\0postgres\0\0')
	const startup = Buffer.alloc(8)
	startup.writeInt32BE(8 + parameters.length, 0)
	startup.writeInt32BE(196_608, 4)
	await send(startup, parameters)
	return {
		/** @description A simple-protocol query, answered up to its ReadyForQuery. */
		query: async (sql: string) => send(frame('Q', `${sql}\0`)),
		send,
		close: () => {
			socket.end(frame('X'))
		},
	}
}
