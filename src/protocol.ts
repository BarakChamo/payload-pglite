/**
 * @description The few pieces of the Postgres wire protocol the session proxy reads and writes:
 * message framing, the message types that open and close a request, and the replies to cancelled
 * requests.
 */

/** @description Messages answered with a ReadyForQuery: Query, Sync and FunctionCall. */
export const REQUESTS: ReadonlySet<string> = new Set(['Q', 'S', 'F'])

/** @description Extended-protocol messages that leave a batch open until the next Sync. */
export const BATCH_MESSAGES: ReadonlySet<string> = new Set(['P', 'B', 'D', 'E', 'C', 'H'])

/** @description What Postgres answers a cancelled statement with (SQLSTATE 57014). */
const CANCELLED = Buffer.from(
	'SERROR\0VERROR\0C57014\0Mcanceling statement due to user request\0\0',
)

type MessageScanner = {
	/** @description Feeds the next bytes of the stream. */
	readonly push: (chunk: Buffer) => void
	/** @description True between messages. */
	readonly atBoundary: () => boolean
}

/**
 * @description Follows message boundaries in a typed protocol stream (a type byte, then a length that
 * counts itself) without copying bodies, and reports each message's type and first body byte, which
 * holds ReadyForQuery's transaction status.
 */
export function scanMessages(
	onMessage: (type: string, first: number | undefined) => void,
): MessageScanner {
	const header = Buffer.alloc(6)
	let headerLength = 0
	let remaining = 0
	const push = (chunk: Buffer): void => {
		let offset = 0
		while (offset < chunk.length) {
			if (remaining > 0) {
				const skipped = Math.min(remaining, chunk.length - offset)
				remaining -= skipped
				offset += skipped
			} else {
				const wanted = headerLength < 5 ? 5 : 6
				const taken = Math.min(wanted - headerLength, chunk.length - offset)
				chunk.copy(header, headerLength, offset, offset + taken)
				headerLength += taken
				offset += taken
				const bodyLength = headerLength < 5 ? 0 : header.readInt32BE(1) - 4
				const complete = headerLength === 6 || (headerLength === 5 && bodyLength <= 0)
				if (complete) {
					headerLength = 0
					remaining = Math.max(bodyLength - 1, 0)
					onMessage(String.fromCodePoint(header[0] ?? 0), bodyLength > 0 ? header[5] : undefined)
				}
			}
		}
	}
	return { push, atBoundary: () => headerLength === 0 && remaining === 0 }
}

/** @description A protocol message: type byte, length that counts itself, body. */
export function frame(type: string, body: Buffer): Buffer {
	const header = Buffer.alloc(5)
	header.write(type, 0)
	header.writeInt32BE(body.length + 4, 1)
	return Buffer.concat([header, body])
}

/** @description Each complete message's type in `data`, which holds whole messages only. */
export function messageTypes(data: Buffer): string[] {
	const types: string[] = []
	for (let offset = 0; offset + 5 <= data.length; offset += 1 + data.readInt32BE(offset + 1)) {
		types.push(String.fromCodePoint(data[offset] ?? 0))
	}
	return types
}

/**
 * @description What Postgres sends for requests cancelled before they ran: an error for each simple
 * query or function call and for each extended-protocol batch, and a ReadyForQuery for each
 * request.
 */
export function cancelledReplies(types: readonly string[]): Buffer {
	const replies: Buffer[] = []
	const ready = frame('Z', Buffer.from('I'))
	let batchFailed = false
	for (const type of types) {
		if (type === 'Q' || type === 'F') {
			replies.push(frame('E', CANCELLED), ready)
		} else if (type === 'S') {
			replies.push(ready)
			batchFailed = false
		} else if (BATCH_MESSAGES.has(type) && !batchFailed) {
			replies.push(frame('E', CANCELLED))
			batchFailed = true
		}
	}
	return Buffer.concat(replies)
}
