/**
 * @description COPY … FROM STDIN, which PGlite cannot serve: its backend reads the rows before the
 * client has sent them, fails with "protocol synchronization was lost", and stops answering every
 * client, in-process calls included. Such statements are refused before they reach PGlite.
 */

/** @description What a refused statement fails with. No quotes: it is embedded in SQL below. */
export const COPY_FROM_STDIN_REFUSED =
	'payload-pglite: COPY FROM STDIN is not supported. PGlite cannot receive COPY data over a ' +
	'connection, and trying stops the database for every client. Insert the rows with INSERT instead.'

/** @description A statement that fails with the refusal, sent to PGlite in place of the COPY. */
const REFUSAL_SQL = `DO $payload_pglite$ BEGIN RAISE EXCEPTION USING MESSAGE = '${COPY_FROM_STDIN_REFUSED}', ERRCODE = 'feature_not_supported'; END $payload_pglite$`

const COMMENTS = /--[^\n]*|\/\*[\s\S]*?\*\//gu
const COPY_FROM_STDIN = /(?:^|;)\s*copy\b[^;]*\bfrom\s+stdin\b/iu

/** @description Whether `sql` contains a COPY … FROM STDIN statement. */
export function isCopyFromStdin(sql: string): boolean {
	return COPY_FROM_STDIN.test(sql.replaceAll(COMMENTS, ' '))
}

/** @description A frontend message: type byte, length that counts itself, body. */
function frame(type: string, body: Buffer): Buffer {
	const header = Buffer.alloc(5)
	header.write(type, 0)
	header.writeInt32BE(body.length + 4, 1)
	return Buffer.concat([header, body])
}

/**
 * @description The message to forward in place of `message`: the same one, or, for a Query or Parse
 * carrying COPY … FROM STDIN, one whose statement fails with the refusal instead, so the client
 * gets an ordinary error in protocol order and the session stays up.
 */
export function guarded(type: string, message: Buffer): Buffer {
	const body = message.subarray(5)
	if (type === 'Q' && isCopyFromStdin(body.toString('utf8', 0, body.length - 1))) {
		return frame('Q', Buffer.from(`${REFUSAL_SQL}\0`))
	}
	if (type === 'P') {
		const nameEnd = body.indexOf(0)
		const queryEnd = body.indexOf(0, nameEnd + 1)
		if (isCopyFromStdin(body.toString('utf8', nameEnd + 1, queryEnd))) {
			// The same statement name, the refusing statement, and no parameter types.
			return frame(
				'P',
				Buffer.concat([
					body.subarray(0, nameEnd + 1),
					Buffer.from(`${REFUSAL_SQL}\0`),
					Buffer.alloc(2),
				]),
			)
		}
	}
	return message
}
