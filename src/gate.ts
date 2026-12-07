/**
 * @description A first-come, first-served turn on PGlite's single session, shared by the proxied
 * client connections and the in-process `query` and `exec`.
 */

export class SessionGate {
	#holder: object | undefined
	readonly #waiting: { readonly owner: object; readonly grant: () => void }[] = []

	/** @description Resolves once `owner` holds the turn. */
	public async acquire(owner: object): Promise<void> {
		if (this.#holder === owner) {
			return
		}
		if (this.#holder === undefined) {
			this.#holder = owner
			return
		}
		await new Promise<void>((grant) => {
			this.#waiting.push({ owner, grant })
		})
	}

	/** @description Gives the turn to the next in line, or forgets a request that never got it. */
	public release(owner: object): void {
		const index = this.#waiting.findIndex((entry) => entry.owner === owner)
		if (index !== -1) {
			this.#waiting.splice(index, 1)
		}
		if (this.#holder !== owner) {
			return
		}
		const next = this.#waiting.shift()
		this.#holder = next?.owner
		next?.grant()
	}

	/** @description Runs `task` while holding the turn. */
	public async run<T>(task: () => Promise<T>): Promise<T> {
		const owner = {}
		await this.acquire(owner)
		try {
			return await task()
		} finally {
			this.release(owner)
		}
	}
}
