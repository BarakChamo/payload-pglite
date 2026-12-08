This directory defines the high-level concepts, business logic, and architecture of this project using markdown. It is managed by [lat.md](https://www.npmjs.com/package/lat.md) — a tool that anchors source code to these definitions. Install the `lat` command with `npm i -g lat.md` and run `lat --help`.

- [[architecture]] — Purpose, the engine-free root entry vs the engine entry, runtime topology, production safety and compatibility.
- [[adapter]] — How `withPGlite` and `pglitePlugin` fit Payload's Postgres adapters to one PGlite connection, and why.
- [[engine]] — `startPGlite`, the session proxy and gate, in-process SQL, COPY refusal and directory ownership.
- [[launcher]] — The `payload-pglite` command: which database a command gets, signals and exit codes.
- [[tests]] — Key test specifications, each tied to its test by an `@lat:` comment.
