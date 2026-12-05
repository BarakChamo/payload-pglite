# Releasing

1. Make sure `main` is green in CI.
2. Update `version` in `package.json` and add a `## x.y.z (date)` section at the top of `CHANGELOG.md`.
3. Run the local checks: `npm run release:check`. It runs `npm run check` (format, lint, Markdown, knip, typecheck, unit and integration tests, build), then `npm pack --dry-run`; check that the file list contains only `dist`, `README.md`, `CHANGELOG.md`, `LICENSE` and `package.json`.
4. Optionally run the remaining suites: `npm run test:e2e` and `scripts/test-payload3.sh all`.
5. Merge to `main`, then tag and push:

   ```bash
   git tag vX.Y.Z && git push origin vX.Y.Z   # the version in package.json
   ```

   The **Release** workflow checks that the tag matches `package.json`, runs the checks, builds the package, attaches the `npm pack` tarball to a GitHub release with the CHANGELOG section as notes, and publishes to npm with provenance once trusted publishing is set up.

**Installing a release before it is on npm:** each GitHub release carries the packed tarball, which any package manager installs by URL:

```bash
npm install https://github.com/BarakChamo/payload-pglite/releases/download/vX.Y.Z/payload-pglite-X.Y.Z.tgz
```

**One-time npm setup:** publishing uses [npm trusted publishing](https://docs.npmjs.com/trusted-publishers), so no npm token is stored. A trusted publisher can only be added once the package exists, so publish the first version by hand (`npm publish --provenance=false` from a clean checkout of the tag, after `npm run build`). Then, on npmjs.com, under `payload-pglite` → Settings → Trusted publishing, add a GitHub Actions publisher: repository `BarakChamo/payload-pglite`, workflow `release.yml`. Until then the workflow skips the npm step and still creates the GitHub release.
