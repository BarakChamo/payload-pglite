# Releasing

1. Make sure `main` is green in CI.
2. Update `version` in `package.json` and add a `## x.y.z (date)` section at the top of `CHANGELOG.md`.
3. Run the local checks: `npm run release:check`. It runs `npm run check` (format, lint, Markdown, knip, typecheck, unit and integration tests, build), then `npm pack --dry-run`; check that the file list contains only `dist`, `README.md`, `CHANGELOG.md`, `LICENSE` and `package.json`.
4. Optionally run the remaining suites: `npm run test:e2e` and `scripts/test-payload3.sh all`.
5. Merge to `main`, then tag and push:

   ```bash
   git tag vX.Y.Z && git push origin vX.Y.Z   # the version in package.json
   ```

   The **Release** workflow checks that the tag matches `package.json`, runs the static checks and unit tests, builds the package, attaches the `npm pack` tarball to a GitHub release with the CHANGELOG section as notes, and publishes to npm with provenance. It doesn't run the integration tests, so tag only a commit that passed CI.

## Installing from GitHub

Each GitHub release carries the packed tarball, which any package manager can install by URL:

```bash
npm install https://github.com/BarakChamo/payload-pglite/releases/download/vX.Y.Z/payload-pglite-X.Y.Z.tgz
```

## npm trusted publishing

Publishing uses [npm trusted publishing](https://docs.npmjs.com/trusted-publishers), so no npm token is stored. The publisher is configured on npmjs.com under `payload-pglite` → Settings → Trusted publishing: a GitHub Actions publisher for the repository `BarakChamo/payload-pglite` and the workflow `release.yml`. If you rename the repository or the workflow file, update it there too, or publishing will fail.
