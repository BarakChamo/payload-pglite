/** @description Recognising COPY … FROM STDIN, and the message sent to PGlite in its place. */

import { describe, expect, test } from 'vitest'

import { COPY_FROM_STDIN_REFUSED, guarded, isCopyFromStdin } from '../../src/copy.js'

/** @description A typed protocol message: type byte, length (counting itself), body. */
function message(type: string, body: Buffer): Buffer {
	const header = Buffer.alloc(5)
	header.write(type, 0)
	header.writeInt32BE(body.length + 4, 1)
	return Buffer.concat([header, body])
}

describe('isCopyFromStdin', () => {
	// @lat: [[tests#Engine#Recognises COPY FROM STDIN as Postgres reads it]]
	test.each([
		['plain', 'COPY item FROM STDIN'],
		[
			'lower case, columns and options',
			"copy item (id, name) from stdin with (format csv, delimiter ',')",
		],
		['as pg_dump writes it', 'COPY public.item (id, name) FROM stdin;'],
		['after other statements', 'BEGIN; COPY item FROM STDIN'],
		['after a line comment', '-- load the fixtures\nCOPY item FROM STDIN'],
		['after a block comment', '/* fixtures */ COPY item FROM STDIN'],
		['across lines', 'COPY item\n  FROM\n  STDIN'],
		['after a string holding --', "SELECT '--'; COPY item FROM STDIN"],
		['after a string holding a quote and ;', "SELECT 'it''s; done'; COPY item FROM STDIN"],
		[
			'after an E-string with an escaped quote',
			String.raw`SELECT E'it\'s; --'; COPY item FROM STDIN`,
		],
		['after a dollar-quoted body', "DO $$ BEGIN PERFORM ';--'; END $$; COPY item FROM STDIN"],
		['after a nested block comment', '/* a /* b */ c */ COPY item FROM STDIN'],
		['on a quoted table name holding ;', 'COPY "odd;name" FROM STDIN'],
	])('should recognise %s', (_case, sql) => {
		expect(isCopyFromStdin(sql)).toBe(true)
	})

	test.each([
		['COPY TO STDOUT', 'COPY item TO STDOUT'],
		['COPY from a file', "COPY item FROM '/tmp/item.csv'"],
		['the words inside a string', "SELECT 'copy item from stdin' AS text"],
		['a table named copy', 'SELECT * FROM copy'],
		['a commented-out COPY', '-- COPY item FROM STDIN\nSELECT 1'],
		['the words after a ; inside a string', "SELECT 'x; copy item from stdin'"],
		['the words in a quoted identifier', 'SELECT 1 AS "a; copy item from stdin"'],
		['the words in a dollar-quoted body', 'SELECT $q$; COPY item FROM STDIN$q$'],
		['a subquery reading a table named stdin', 'COPY (SELECT * FROM stdin) TO STDOUT'],
		['a $1 parameter', 'SELECT $1; SELECT 2'],
	])('should not mistake %s for it', (_case, sql) => {
		expect(isCopyFromStdin(sql)).toBe(false)
	})
})

describe('guarded', () => {
	test('should pass other messages through as they are', () => {
		const query = message('Q', Buffer.from('SELECT 1\0'))
		expect(guarded('Q', query)).toBe(query)
	})

	test('should replace a simple query with one that fails with the refusal', () => {
		const replaced = guarded('Q', message('Q', Buffer.from('COPY item FROM STDIN\0')))
		const sql = replaced.subarray(5, -1).toString()
		expect(replaced.readInt32BE(1)).toBe(replaced.length - 1)
		expect(sql).toMatch(/^DO \$payload_pglite\$ BEGIN RAISE EXCEPTION/u)
		expect(sql).toContain(COPY_FROM_STDIN_REFUSED)
		expect(sql).not.toMatch(/copy\s+item/iu)
	})

	test('should keep a Parse message’s statement name and drop its parameter types', () => {
		// Given: a named Parse of a COPY, declaring one parameter type
		const types = Buffer.alloc(6)
		types.writeInt16BE(1, 0)
		types.writeInt32BE(23, 2)
		const parse = message('P', Buffer.concat([Buffer.from('load\0COPY item FROM STDIN\0'), types]))
		// When: it is guarded
		const body = guarded('P', parse).subarray(5)
		// Then: the same name, the refusing statement, and zero parameter types
		const nameEnd = body.indexOf(0)
		const queryEnd = body.indexOf(0, nameEnd + 1)
		expect(body.subarray(0, nameEnd).toString()).toBe('load')
		expect(body.subarray(nameEnd + 1, queryEnd).toString()).toContain(COPY_FROM_STDIN_REFUSED)
		expect(body.subarray(queryEnd + 1)).toStrictEqual(Buffer.alloc(2))
	})
})
