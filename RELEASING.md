# Releasing

This is the same shape most single-package npm CLIs use: keep a changelog while developing, bump the version only when shipping, then let CI publish from a matching git tag.

`main` may sit ahead of npm. That is normal. The published version is the latest `v*` tag, not every commit on `main`.

## During development

1. Land features and fixes on `main`.
2. Leave `package.json` at the last published version.
3. Add notable user-facing changes under `## [Unreleased]` in `CHANGELOG.md`.

Do not tag, publish, or bump the version for ordinary commits.

## Version choice

- `patch`: backward-compatible fixes only
- `minor`: new features
- `major`: incompatible public CLI / config changes

While the package is `0.y.z`, features bump `minor`. A Drogon stack landing after `0.2.4` should have been `0.3.0`, not another patch.

## Release

From a clean `main` that already contains the work:

```bash
npm test
node scripts/prepare-release.mjs minor   # or patch / major / 0.3.0
npm test
git add package.json package-lock.json CHANGELOG.md
git commit -m "release: vX.Y.Z"
git push origin HEAD
# Wait for CI (ubuntu-latest + windows-latest, Node 20 & 22) to pass, then tag:
git tag -a vX.Y.Z -m "vX.Y.Z"
git push origin vX.Y.Z
```

`prepare-release.mjs` refuses to run when `[Unreleased]` is empty, moves those notes into `## [X.Y.Z] - YYYY-MM-DD`, and bumps `package.json` plus `package-lock.json`.

Pushing the tag starts `.github/workflows/release.yml`. That workflow:

1. Runs `verify` across `ubuntu-latest` and `windows-latest` (Node 20 & 22): `release-check`, `typecheck`, and `npm test`
2. Blocks `publish` until all `verify` matrix jobs succeed
3. Fails unless the tag is `v` + `package.json` version and `CHANGELOG.md` has a dated, non-empty section
4. Publishes to npm with OIDC trusted publishing
5. Creates a GitHub Release whose body is the changelog section, not a raw commit dump

## After publish

Confirm all four agree:

```bash
node bin/guard-ai.mjs --version
npm view guard-ai version
gh release view vX.Y.Z
git rev-parse vX.Y.Z^{}
```

Never move or reuse a published tag. Never republish the same npm version. If a release is bad, ship a new version.

## What not to do

- Do not tag an unbumped `package.json`
- Do not bump the version without changelog notes
- Do not use `generate_release_notes` as the GitHub Release body
- Do not treat `npx guard-ai@latest` as proof that `main` was released
- Do not publish from a laptop when the tag workflow is healthy
