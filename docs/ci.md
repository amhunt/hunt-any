# Compare coverage on a pull request

Check out the trusted base commit in `base/` and the proposed revision in `head/`, side by side in a fresh CI job. Get the base commit from the CI event. Pin [AnyHunt](https://github.com/amhunt/hunt-any) and TypeScript in the base project's lockfile.

Save a [policy](cli.md#define-a-coverage-policy) as `hunt-any.config.json` beside the base project's `tsconfig.json`. For example, this policy protects both coverage percentages and blocks new sources of `any` even when the scores stay flat.

```json
{
  "projectId": "storefront",
  "references": { "preventDecrease": true },
  "symbols": { "preventDecrease": true },
  "origins": { "preventNew": true }
}
```

Run the following from the parent directory. Each checkout gets its own dependencies. Both scans use the base checkout's binary, compiler and settings so the pull request can change application dependencies while the policy stays fixed.

```sh
set -eu
root="$PWD"
cli="$root/base/node_modules/.bin/hunt-any"
config="$root/base/hunt-any.config.json"
(
  cd base
  npm ci --ignore-scripts
  "$cli" -v
  "$cli" scan -p . --config "$config" --json "$root/base.json"
)
(
  cd head
  npm ci --ignore-scripts
  "$cli" check -p . --config "$config" \
    --baseline "$root/base.json" --json "$root/head.json"
)
```

Keep the baseline outside the proposed checkout. A dependency upgrade can expose `any` in unchanged files, so scan the whole project on each revision. If the project needs generated declarations, make them available to each scan using your build process.

## Keep comparisons consistent

- Use a separate baseline per project. Choose a unique `projectId` for each project, particularly in monorepos. You can omit it when the inferred [project identity](api.md#baseline-identity) is stable across checkouts.
- The example runs in focused mode with test files excluded. To include tests or run an exhaustive audit, set `includeTests` or `mode` in the shared config. Use the same `ignoreOrigins` selectors on both sides. Review `suppressed.rules` in the reports for unused exceptions.
- Both reports need schema and analysis version **3**, matching TypeScript versions, compiler fingerprints and analysis settings. Changes to compiler options or file selectors can invalidate the comparison. Review scope changes separately and generate a fresh baseline with the approved settings.
- Preserve the [CLI exit code](cli.md#compare-two-revisions-in-ci). Success returns 0. A policy failure returns 1. An incompatible baseline, invalid invocation or incomplete scan returns 2. Inspect `issues` for syntax errors, missing types or traversal limits. Keep reports with project artifacts because they include paths, identifiers and exception reasons.
