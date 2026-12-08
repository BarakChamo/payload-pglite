/** @description The session gate's turn order and the protocol scanner's message boundaries. */

import { describe, expect, test } from 'vitest'

import { SessionGate } from '../../src/gate.js'
import { scanMessages } from '../../src/protocol.js'

/** @description A typed protocol message: type byte, length (counting itself), body. */
function message(type: string, body: Buffer = Buffer.alloc(0)): Buffer {
	const header = Buffer.alloc(5)
	header.write(type, 0)
	header.writeInt32BE(body.length + 4, 1)
	return Buffer.concat([header, body])
}

describe('scanMessages', () => {
	const stream = Buffer.concat([
		message('C', Buffer.from('SELECT 1\0')),
		message('Z', Buffer.from('T')),
		message('1'),
		message('Z', Buffer.from('I')),
	])
	const expected = [
		['C', 'S'.codePointAt(0)],
		['Z', 'T'.codePointAt(0)],
		['1', undefined],
		['Z', 'I'.codePointAt(0)],
	]

	// @lat: [[tests#Engine#Scans protocol messages across chunk boundaries]]
	test('should report every message with its first body byte, whole or byte by byte', () => {
		// Given: the same stream delivered at once and one byte at a time
		for (const chunks of [[stream], [...stream].map((byte) => Buffer.from([byte]))]) {
			const seen: [string, number | undefined][] = []
			const scanner = scanMessages((type, first) => {
				seen.push([type, first])
			})
			// When: it is scanned
			for (const chunk of chunks) {
				scanner.push(chunk)
			}
			// Then: the same messages, ending on a boundary
			expect(seen).toStrictEqual(expected)
			expect(scanner.atBoundary()).toBe(true)
		}
	})

	test('should know when it stops inside a message', () => {
		// Given: a scanner
		const scanner = scanMessages(() => {})
		// When: it is given half a header, then the rest but part of the body
		scanner.push(stream.subarray(0, 3))
		const midHeader = scanner.atBoundary()
		scanner.push(stream.subarray(3, 8))
		// Then: neither is a boundary
		expect(midHeader).toBe(false)
		expect(scanner.atBoundary()).toBe(false)
	})
})

describe('SessionGate', () => {
	// @lat: [[tests#Engine#The gate hands turns over first come, first served]]
	test('should hand the turn over first come, first served', async () => {
		// Given: one holder and two waiting
		const gate = new SessionGate()
		const [first, second, third] = [{}, {}, {}]
		const order: string[] = []
		await gate.acquire(first)
		const secondTurn = gate.acquire(second).then(() => order.push('second'))
		const thirdTurn = gate.acquire(third).then(() => order.push('third'))
		// When: each releases in turn
		gate.release(first)
		await secondTurn
		gate.release(second)
		await thirdTurn
		// Then: they ran in arrival order
		expect(order).toStrictEqual(['second', 'third'])
	})

	test('should drop a waiter that leaves before its turn', async () => {
		// Given: a holder, a waiter that gives up, and one that stays
		const gate = new SessionGate()
		const [holder, leaver, stayer] = [{}, {}, {}]
		await gate.acquire(holder)
		void gate.acquire(leaver)
		const stayed = gate.acquire(stayer)
		// When: the leaver releases before its turn, then the holder releases
		gate.release(leaver)
		gate.release(holder)
		// Then: the turn goes straight to the one that stayed
		await expect(stayed).resolves.toBeUndefined()
	})

	test('should run tasks one at a time and release after a failure', async () => {
		// Given: a gate and a failing task
		const gate = new SessionGate()
		let running = 0
		let most = 0
		const task = async () => {
			running += 1
			most = Math.max(most, running)
			await new Promise((resolve) => {
				setTimeout(resolve, 5)
			})
			running -= 1
		}
		// When: a failure and several tasks run through it
		await expect(
			gate.run(async () => {
				throw new Error('boom')
			}),
		).rejects.toThrow('boom')
		await Promise.all([gate.run(task), gate.run(task), gate.run(task)])
		// Then: never two at once, and the failure did not keep the turn
		expect(most).toBe(1)
	})
})
