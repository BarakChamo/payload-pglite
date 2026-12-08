/**
 * @description COPY … FROM STDIN, which PGlite cannot serve: its backend reads the rows before the
 * client has sent them, fails with "protocol synchronization was lost", and stops answering every
 * client, in-process calls included. Such statements are refused before they reach PGlite.
 */

import { frame } from './protocol.js'

/** @description What a refused statement fails with. No quotes: it is embedded in SQL below. */
export const COPY_FROM_STDIN_REFUSED =
	'payload-pglite: COPY FROM STDIN is not supported. PGlite cannot receive COPY data over a ' +
	'connection, and trying stops the database for every client. Insert the rows with INSERT instead.'

/** @description A statement that fails with the refusal, sent to PGlite in place of the COPY. */
const REFUSAL_SQL = `DO $payload_pglite$ BEGIN RAISE EXCEPTION USING MESSAGE = '${COPY_FROM_STDIN_REFUSED}', ERRCODE = 'feature_not_supported'; END $payload_pglite$`

const COPY_FROM_STDIN = /^\s*copy\b[^;]*\bfrom\s+stdin\b/iu
const DOLLAR_TAG = /^\$(?:[A-Za-z_][\w]*)?\$/u

/** @description Index just past the quote that closes the literal or identifier opened at `start`. */
function closingQuote(sql: string, start: number, backslashEscapes: boolean): number {
	const quote = sql[start]
	let index = start + 1
	while (index < sql.length) {
		if (backslashEscapes && sql[index] === '\\') {
			index += 2
		} else if (sql[index] === quote) {
			// A doubled quote is an escaped quote, not the end.
			if (sql[index + 1] !== quote) {
				return index + 1
			}
			index += 2
		} else {
			index += 1
		}
	}
	return sql.length
}

/** @description Index just past the block comment opened at `start`; Postgres nests them. */
function closingComment(sql: string, start: number): number {
	let depth = 0
	let index = start
	while (index < sql.length) {
		if (sql.startsWith('/*', index)) {
			depth += 1
			index += 2
		} else if (sql.startsWith('*/', index)) {
			depth -= 1
			index += 2
			if (depth === 0) {
				return index
			}
		} else {
			index += 1
		}
	}
	return sql.length
}

/**
 * @description `sql`'s top-level statements as code alone: strings, quoted identifiers and
 * dollar-quoted bodies become placeholders, comments and parenthesised groups become spaces, so
 * neither a `;` nor a `--` inside them, nor a subquery's `FROM stdin`, is mistaken for structure.
 */
function topLevelStatements(sql: string): string[] {
	const statements: string[] = []
	let current = ''
	let depth = 0
	let index = 0
	const emit = (text: string): void => {
		if (depth === 0) {
			current += text
		}
	}
	while (index < sql.length) {
		const char = sql[index] ?? ''
		const previous = sql[index - 1] ?? ''
		const dollar = char === '$' && !/\w/u.test(previous) ? DOLLAR_TAG.exec(sql.slice(index)) : null
		if (sql.startsWith('--', index)) {
			const end = sql.indexOf('\n', index)
			index = end === -1 ? sql.length : end
			emit(' ')
		} else if (sql.startsWith('/*', index)) {
			index = closingComment(sql, index)
			emit(' ')
		} else if (char === "'") {
			// E'…' strings take backslash escapes; standard strings don't.
			const escaped = /[Ee]/u.test(previous) && !/\w/u.test(sql[index - 2] ?? '')
			index = closingQuote(sql, index, escaped)
			emit("''")
		} else if (char === '"') {
			index = closingQuote(sql, index, false)
			emit('_')
		} else if (dollar !== null) {
			const end = sql.indexOf(dollar[0], index + dollar[0].length)
			index = end === -1 ? sql.length : end + dollar[0].length
			emit("''")
		} else if (char === '(') {
			emit(' ')
			depth += 1
			index += 1
		} else if (char === ')') {
			depth = Math.max(depth - 1, 0)
			index += 1
		} else if (char === ';' && depth === 0) {
			statements.push(current)
			current = ''
			index += 1
		} else {
			emit(char)
			index += 1
		}
	}
	statements.push(current)
	return statements
}

/** @description Whether `sql` contains a COPY … FROM STDIN statement. */
export function isCopyFromStdin(sql: string): boolean {
	return topLevelStatements(sql).some((statement) => COPY_FROM_STDIN.test(statement))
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
