# Releasing AnyHunt

The private workspace produces two public npm packages. Release `hunt-any` first because `eslint-plugin-hunt-any` depends on that exact version.

## Rehearse locally

Use a clean checkout with Node 24. Keep the versions in both package manifests and the plugin’s core dependency in sync. Refresh `package-lock.json` with `npm install --package-lock-only` after a version change. Update the changelog and installation examples.

```sh
npm ci --ignore-scripts
npm run release:check
```

This builds and tests both packages, installs them in an isolated consumer, writes the archives under `dist/` and runs `npm publish --dry-run` for each. Inspect the printed contents, metadata and distribution tags. A prerelease goes to `beta`, a stable version to `latest`. A dry run does not reserve either name or verify publishing rights.

npm also assigned `latest` to the [first version of each package](https://github.com/npm/cli/issues/8490). Until the first stable release, an unqualified install can therefore resolve to a beta. Use `@beta` for the current prerelease.

## Verify the trusted publishers

The first beta used a maintainer’s authenticated npm session. Both packages now trust the GitHub Actions workflow [`release.yml`](../.github/workflows/release.yml) in `amhunt/hunt-any`, without a GitHub environment. npm allows the workflow to publish directly or stage a version. The workflow publishes directly with provenance. It uses GitHub’s short-lived identity token and requires no npm token secret.

To inspect the saved settings, sign in as a maintainer with [npm CLI 11.15.0 or later](https://docs.npmjs.com/cli/v11/commands/npm-trust/).

```sh
npm trust list hunt-any --json
npm trust list eslint-plugin-hunt-any --json
```

Check `repository`, `file` and the direct publish permission (`createPackage`) on each package. If the repository or workflow is renamed, update [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) on both packages before the next release.

## Publish through GitHub

1. Confirm that the [verification matrix](../.github/workflows/verify.yml) passed for the release commit and the version is unused on npm.
2. Create a GitHub release for that commit with the tag `v<package version>`. Mark a beta as a prerelease. Publishing the release triggers [the release workflow](../.github/workflows/release.yml). Pushes and draft releases do not publish packages.
3. The workflow repeats the rehearsal, verifies the tag against both manifests and publishes the same archives with provenance. It waits up to 20 minutes per package for the tag, version and matching archive to become available. It only submits the plugin after the core download verifies. The first beta was submitted manually. Start with a new version for the first automated release.
4. Check the registry versions and tags with `npm dist-tag ls hunt-any` and `npm dist-tag ls eslint-plugin-hunt-any`. Install the published versions in a clean project and run `npx hunt-any --version` and a typed lint check.

npm can accept an upload while the registry is still processing it. To check the published versions against the original archives in `dist/` without publishing, run `node scripts/release.mjs --verify`. If only one package was submitted, confirm which version is present before retrying. Publish only the missing package from the same verified commit. An existing npm version cannot be overwritten.
