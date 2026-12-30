# Releasing AnyHunt

The private workspace produces two public npm packages. Release `hunt-any` first because `eslint-plugin-hunt-any` depends on that exact version.

## Rehearse locally

Use a clean checkout with Node 24. Keep the versions in both package manifests and the plugin’s core dependency in sync. Refresh `package-lock.json` with `npm install --package-lock-only` after a version change. Update the changelog and installation examples.

```sh
npm ci --ignore-scripts
npm run release:check
```

This builds and tests both packages, installs them in an isolated consumer, writes the archives under `dist/` and runs `npm publish --dry-run` for each. Inspect the printed contents, metadata and distribution tags. A prerelease goes to `beta`, a stable version to `latest`. A dry run does not reserve either name or verify publishing rights.

## Set up npm

Check the account and ownership of both names before the first release. If the packages do not exist yet, a maintainer with publishing rights can bootstrap them from the reviewed tarballs using an authenticated npm session. The following commands **publish publicly**. Run them only for an approved first beta.

```sh
npm whoami
npm publish ./dist/hunt-any-0.3.0-beta.0.tgz --access public --tag beta
npm publish ./dist/eslint-plugin-hunt-any-0.3.0-beta.0.tgz --access public --tag beta
```

For subsequent releases, configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) separately on both npm packages. Select GitHub Actions, owner `amhunt`, repository `hunt-any`, workflow filename `release.yml` and no environment. The workflow uses a GitHub-hosted runner, Node 24 and npm 11.5.1 or newer. No npm token belongs in the repository.

## Publish through GitHub

1. Confirm that the [verification matrix](../.github/workflows/verify.yml) passed for the release commit and the version is unused on npm.
2. Create a GitHub release for that commit with the tag `v<package version>`. Mark a beta as a prerelease. Publishing the release triggers [the release workflow](../.github/workflows/release.yml). Pushes and draft releases do not publish packages.
3. The workflow repeats the rehearsal, verifies the tag against both manifests and publishes the same archives with provenance. It stops if the core publish fails. If a version was bootstrapped manually, skip this automation for that version.
4. Check the registry versions and tags with `npm view hunt-any dist-tags` and `npm view eslint-plugin-hunt-any dist-tags`. Install the published versions in a clean project and run `npx hunt-any --version` and a typed lint check.

If publishing succeeds for only one package, confirm which version is present before retrying. Publish only the missing package from the same verified commit. An existing npm version cannot be overwritten.
