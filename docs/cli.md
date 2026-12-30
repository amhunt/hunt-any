# CLI and pull request checks

Run [AnyHunt](https://github.com/amhunt/hunt-any) from a package script or with `npx` after [installation](../packages/core/README.md#install). Each invocation analyzes one TypeScript project. File arguments are relative to the current working directory.

## Investigate an unsafe type

```sh
npx hunt-any -v
npx hunt-any scan --project tsconfig.json
npx hunt-any scan -p packages/app --limit 5 --json report.json
npx hunt-any scan --mode exhaustive --include-tests --json audit.json
```

By default, a scan uses **focused** mode and skips test files. It keeps direct `any` and structural paths through data, parameters and results, including those from dependencies. Choose **exhaustive** mode to investigate incidental paths as well. Both modes inspect the parameters and return type of the selected signature at a call, constructor or JSX component. Passing a function as a value exposes all its overloads. Static bracket reads such as `customer['name']` count like `customer.name`.

File selection and mode are independent. Test files have a `.test`, `.spec`, `.pw`, `.cy` or `.e2e` suffix before their TypeScript extension, or sit under a directory named `test`, `tests` or `__tests__` relative to the project. Matching is case-sensitive. Use `--include-tests` to include those references in the scan and both coverage denominators.

Start with the largest group in the terminal. Each group describes a source of `any` and shows a path from an affected identifier to that source. If the source belongs to an SDK, the path can explain why a dependency update changed coverage in untouched files.

In the [SDK fixture](../fixtures/sdk), `Customer` has a safe `name` and a `metadata` field of type `Record<string, any>`. Run `npx hunt-any scan -p fixtures/sdk` from the built repository to inspect the three affected references in this function.

```ts
import type { Customer } from 'some-sdk'

export function diff(current: Customer, previous: Customer) {
  return current.name === previous.name ? null : current.name
}
```

The three `name` reads are clear. Reference coverage on this line is 3/6 (50%). The three `name` reads share a symbol, so symbol coverage is 1/3 (33.33%). An identifier with multiple paths to `any` can appear in several origin groups. Coverage counts each reference once.

## Command options

| Option | Behavior |
| --- | --- |
| `-p, --project <path>` | TypeScript config file or a directory containing `tsconfig.json`. Defaults to `tsconfig.json` in the current directory. |
| `--project-id <id>` | Overrides the [project identity](api.md#baseline-identity) for comparisons across checkouts. |
| `--mode <mode>` | Runs in `focused` mode by default. Choose `exhaustive` for a broader audit. |
| `--include-tests` | Includes test files in either mode. |
| `--limit <n>` | Displays up to `n` origins. New sources come first in comparisons, then larger groups within each category. Defaults to 10. Use 0 for just the summary. |
| `--json <file>` | Writes the complete project report, including all findings and source paths. |
| `--json -` | Writes the report to standard output and sends failures to standard error. |
| `--config <file>` | Loads settings for `scan` and `check`. Defaults to `hunt-any.config.json` beside the selected TypeScript config. |
| `--baseline <file>` | Supplies an earlier JSON report to `check` for comparison. |
| `-v, --version` | Prints the package name and installed version. |
| `-h, --help` | Prints usage. |

## Share analysis settings

The CLI, TypeScript API and ESLint plugin read `hunt-any.config.json` beside the selected `tsconfig.json`. The following example gives the project a stable name. Each key is optional. CLI flags and explicit API or ESLint options override the corresponding settings.

```json
{
  "projectId": "storefront",
  "mode": "focused",
  "includeTests": false
}
```

Add any exceptions or CI checks below to the same top-level JSON object. `scan` validates the configuration and reports results. `check` also enforces the policy.

## Ignore a dependency origin

If your SDK adapter validates a specific field, you can waive indirect paths to that declaration. Copy `package` from `origins[].packageName` and `member` from `origins[].label` in the JSON report. Both names must match exactly. Each pair needs a nonempty `reason`. Wildcards and duplicate pairs are rejected.

```json
{
  "ignoreOrigins": [
    {
      "package": "some-sdk",
      "member": "Customer.metadata",
      "reason": "The customer adapter validates metadata before use."
    }
  ]
}
```

For the SDK fixture this suppresses three paths and clears three references. The six references and three symbols remain in the denominators. A reference with a second, unwaived origin stays affected. A token whose own type is `any` always remains visible.

The terminal summarizes suppressed paths and cleared references. A complete scan also lists unused exceptions. The JSON report includes per-rule matches and reasons under [`suppressed`](api.md#report-format). Changing a package or member changes the scope, so rescan the base revision with the new selectors.

## Define a coverage policy

This example uses the policy keys in `hunt-any.config.json`. It requires both scores to remain at or above 98.5%. It also rejects new sources of `any` and decreases in reference coverage even if the project still meets both minimums.

```json
{
  "references": { "minimum": 98.5, "preventDecrease": true },
  "symbols": { "minimum": 98.5, "preventDecrease": false },
  "origins": { "preventNew": true }
}
```

Each setting is optional. Set `minimum` to a percentage from 0 through 100. Set `preventDecrease` to `true` to fail when that percentage falls relative to the baseline. Comparisons use the raw counts before rounding. A gain in one metric cannot offset a failure in the other.

- To enforce only fixed minimums, omit both `preventDecrease` and `origins` and run `npx hunt-any check`.
- To prevent either score from dropping without a configured policy, run `npx hunt-any check --baseline base.json`.
- If the config defines any policy keys, enable at least one check. Only the configured checks apply. Supplying a baseline also displays the previous percentages.

A percentage can rise even when a change adds unsafe references. For example, adding one affected reference and 199 clear ones to a project with 990 clear references out of 1,000 raises its score from 99% to 99.08%. Inspect the findings when reviewing changes to an API.

## Reject new sources of `any`

Use this policy by itself to allow existing debt while blocking newly exposed origins.

```json
{ "origins": { "preventNew": true } }
```

Run `npx hunt-any check --baseline base.json`. Suppose `Customer.metadata` already contains `any` and an SDK update adds `Customer.billing: any`. All three customer references in the earlier example were already affected. The scores stay flat. The origin check still fails, marks `Customer.billing` as `NEW` and shows three references across two symbols.

The check compares the origins reachable from eligible references in the selected mode. A previously unused declaration becoming reachable can trigger it. More uses of an existing origin alone do not trigger it. Pair the origin rule with coverage checks to detect both kinds of changes.

Baseline matching uses each origin’s stable `key`. Moving a declaration down a few lines keeps the same identity. Renaming a member or moving a local declaration to another file can change it. If several origins share a key, AnyHunt counts occurrences and reports excess ones in source order. The exact site of a new occurrence may be ambiguous. Fixing one origin does not cancel the addition of a different one.

When a baseline is supplied, the terminal reports new origins even if `preventNew` is disabled. For each new origin it counts previously clear references by matching positions in unchanged files. References in new or edited files are listed separately because a position might have moved. `--json` writes the current scan so it can serve as a future baseline. With `--json -`, policy failures go to standard error.

## Compare two revisions in CI

See the [CI recipe](ci.md) for a side-by-side comparison using the same trusted config on both revisions. For separate jobs, follow these steps.

1. Use a trusted checkout of the comparison commit. Install that revision's dependencies and run `npx hunt-any scan --json base.json`. Save the report as a CI artifact keyed to that commit and project.
2. Install the pull request's dependencies in the other checkout. Retrieve the trusted artifact as `base.json`. Retrieve the trusted config alongside the report. Use the same approved binary, TypeScript version and analysis settings.
3. Run `npx hunt-any check --config ../base/hunt-any.config.json --baseline base.json --json head.json` with the trusted config path adjusted to your setup. Preserve the command's exit code. The reports contain project-relative paths and identifiers, so share them only with people who can access the project.

Both reports need [matching identity and settings](api.md#baseline-identity). Schema and analysis versions are both **3**. Regenerate older reports. A change in TypeScript version, relevant compiler options, file selection, mode, test inclusion or exception selectors invalidates a comparison. An explicit `--project-id` stabilizes the project name across checkout layouts. Compiler settings and scope are still checked separately.

Always compare the full project. A shared type change can affect many files outside the diff.

| Exit code | Meaning |
| --- | --- |
| 0 | A complete scan finished, or all enabled checks passed. Findings alone do not fail `scan`. |
| 1 | At least one coverage or origin check failed. |
| 2 | The command could not establish a reliable result. Check arguments, policy, analysis issues and baseline compatibility. An enabled metric also requires a nonzero denominator. |

An incomplete scan preserves confirmed findings in the JSON output and exits with code 2. Resolve syntax errors, missing dependencies or traversal issues before using it as a baseline.

An empty denominator appears as `n/a`. Verify that the selected project includes value references and that TypeScript can resolve their symbols. If the base revision genuinely has no eligible references or symbols yet, use a fixed minimum for that metric until the baseline contains eligible uses.
