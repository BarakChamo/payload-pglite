# Security policy

## Supported versions

Fixes go into the latest release. payload-pglite is pre-1.0, so upgrade to the newest `0.x` to get them.

| Version        | Supported |
| -------------- | --------- |
| latest `0.2.x` | ✅        |
| older          | ❌        |

## Reporting a vulnerability

Please don't open a public issue. Report it privately through GitHub: **[Report a vulnerability](https://github.com/BarakChamo/payload-pglite/security/advisories/new)** (Security tab → Advisories).

Include what you can of:

- the affected version, Payload version and adapter;
- what an attacker can do, and what they need;
- steps or a minimal config to reproduce.

You'll get an acknowledgement within a few days. Once a fix is released, the advisory is published with credit to you, unless you'd rather stay anonymous.

## What counts

payload-pglite is for development, tests and CI. The most serious issues are those where it affects a deployed app, exposes the database or its credentials, or corrupts data:

- the wrapper or plugin changing a deployed adapter when no PGlite URL is set;
- the root entry loading PGlite, the socket server or the lock library into a deployed app;
- the socket listening on anything but loopback, or a URL other than a loopback Postgres URL being accepted;
- error messages repeating a database URL or its credentials;
- the command running under `NODE_ENV=production`, or two processes writing one data directory.

Not in scope: vulnerabilities in Payload, PGlite or node-postgres themselves (report those upstream), and anything that needs local access to a developer's machine, which the loopback socket already grants by design.
