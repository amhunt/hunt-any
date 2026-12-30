# Contributing to AnyHunt

Use Node.js 22.13+ or 24 and npm. Start at the workspace root.

```sh
npm ci
npm run verify
```

Verification builds both packages, runs the tests and packs each package into a temporary directory. The smoke test installs them in a clean consumer, compiles a TypeScript client and checks that the API, CLI and ESLint agree after an SDK change and revert. npm may need registry metadata on the first run.

## Contribute a failing example

1. Reduce the issue to a small synthetic TypeScript file. Include the compiler version and relevant settings. Remove private declarations, file paths and customer data.
2. Copy a test in [analysis.test.mjs](packages/core/test/analysis.test.mjs) using its `project` helper. If the type comes from an SDK, add a tiny declaration under the test project's `node_modules/some-sdk`. The helper creates and cleans up its own project.
3. Assert the affected tokens, their paths, origin spans and both coverage counts. Add a control that changes just the field in question to `unknown`. Confirm which findings disappear. For an editor issue, include the expected token range in [rule.test.mjs](packages/eslint-plugin/test/rule.test.mjs).
4. Run the focused test. Include the observed failure with the proposed regression test or fix.

```sh
npm run build
node --test packages/core/test/analysis.test.mjs
```

## Check the change

- Keep value-reference selection in [the collector](packages/core/src/compiler/references.ts). Separate structural traversal in [the graph](packages/core/src/analysis/graph.ts) from [source attribution](packages/core/src/analysis/origins.ts). Compiler objects belong to one program and stay out of JSON.
- For traversal changes, run `npm run benchmark` after building. Compare repeated uses and recursive shapes using the [benchmark guide](docs/benchmark.md).
- Update the [API contract](docs/api.md) and [changelog](CHANGELOG.md). Bump `schemaVersion` for incompatible report formats or `analysisVersion` for changes that make the metrics incomparable. Include a baseline compatibility test.
- Run `npm run verify` before submitting a change. CI covers TypeScript 5.9 and 6.0. Explain changes to either coverage denominator in the pull request.

## Prepare a local release candidate

Keep both package versions and the plugin's dependency on the core package in sync. Check the fixture with `npm run demo`. Run `npm run release:check` and inspect both archives under `dist/`. Verify licenses, declarations, the CLI entry point and package examples. Follow the [release guide](docs/releasing.md) to configure npm and rehearse publication.
