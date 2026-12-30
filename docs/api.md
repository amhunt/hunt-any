# AnyHunt API

Use the ESM package [`hunt-any`](https://github.com/amhunt/hunt-any) with your project's TypeScript compiler.

## Project snapshots

`analyzeProject(options?)` returns a `Promise<ProjectReport>`. A missing or invalid configuration can reject the promise. A scan can also finish with partial results, so check `complete` before using coverage.

```ts
import { analyzeProject } from 'hunt-any'

const report = await analyzeProject({ project: '.' })
if (!report.complete) throw new Error(JSON.stringify(report.issues))
console.log(report.coverage, report.suppressed)
```

For repeated queries, `createAnalyzer(options?)` creates a synchronous snapshot. The following example runs from the repository root.

```ts
import { createAnalyzer } from 'hunt-any'

const analyzer = createAnalyzer({ project: 'fixtures/sdk' })
const first = analyzer.scan().findings[0]
if (first) {
  const result = analyzer.inspectReference({ file: first.file, offset: first.start })
  if (result?.status === 'affected') console.log(result.origins)
}
console.log(analyzer.stats().expandedTypes)
```

`inspectReference` accepts absolute paths or paths relative to the TypeScript configuration directory. Pass a zero-based UTF-16 offset in the range `[start, end)` of a token. The result is `null` outside a value reference. Otherwise its `status` is `clear`, `affected` or `incomplete`. An unknown file throws. The first query analyzes that file and later queries reuse the result. Treat reports as read-only and recreate the analyzer when files, dependencies or settings change.

## Options

Both project entry points accept `ProjectOptions`. Explicit options override [`hunt-any.config.json`](cli.md#share-analysis-settings) one field at a time.

| Option | Behavior |
| --- | --- |
| `project` | TypeScript configuration file or directory containing `tsconfig.json`. Defaults to `tsconfig.json` in the working directory. |
| `config` | Path to the AnyHunt JSON file. Defaults to the file beside the selected TypeScript config. Set `false` to skip discovery. Explicit paths resolve from the working directory. |
| `projectId` | Stable name for comparisons across checkouts. Defaults to an inferred [project identity](#baseline-identity). |
| `mode` | `'focused'` by default or `'exhaustive'` to include incidental paths. |
| `includeTests` | Defaults to `false`. Set `true` to include test files in either mode. |
| `ignoreOrigins` | Array of exact `{ package, member, reason }` exceptions. Pass `[]` to clear configured exceptions. |

For an existing compiler host, `analyzeFile(program, sourceFile, options?)` returns a synchronous `FileAnalysis`. The file must belong to that program. This entry point accepts only `AnalysisOptions`, the last three rows above. It reads shared settings once per program and caches results by program and options. It reports file findings, origins, suppression counts and analysis issues. Use a project scan for coverage and project diagnostics. Only the CLI's `check` command enforces a CI policy.

## Choosing a scope

Each path has a `classification`.

| Classification | Example | Modes |
| --- | --- | --- |
| `direct` | The reference has type `any`. | Both |
| `structural` | A data field, container, callback, parameter or result exposes `any`. | Both |
| `incidental` | An unused method on the containing object returns `Promise<any>`. | Exhaustive |

Focused mode skips method declarations reached through the containing object, namespace exports reached through their qualifier, synthetic prototypes and some platform and React metadata. Reading or calling the member itself still analyzes its type. For example, `run(): any` on an object is a method and `run: () => any` is a data field. The field stays in scope even if the code reads a different property.

Both modes use the signature TypeScript selects for a call, a `new` expression or a JSX component, including inferred or explicit type arguments. They inspect parameters and results. Passing an overloaded function as a value exposes all its overloads.

By default, files with a `.test`, `.spec`, `.pw`, `.cy` or `.e2e` suffix before the extension and files in `test`, `tests` or `__tests__` directories are skipped. Matching is case-sensitive and relative to the project. Skipped files can supply types to other files. Their own references are excluded from both scores, file analysis returns no findings for them, and reference queries return `null`.

## Report format

The [public types](../packages/core/src/report/types.ts) describe the serializable report. Both `schemaVersion` and `analysisVersion` are **3**. Regenerate older baselines.

| Field | Meaning |
| --- | --- |
| `settings` | Mode, test inclusion, exception selectors, traversal limits, signature coverage and treatment of dependencies. |
| `typescriptVersion`, `project` | Compiler version and display path of the TypeScript config relative to the working directory. |
| `projectId`, `compilerHash` | Project identity and a fingerprint of compiler options and source selection. |
| `complete`, `issues` | Whether the scan can be used in CI and what prevented a complete result. |
| `sourceHashes` | Project-relative implementation files and content hashes for matching unchanged reference positions. |
| `coverage.references` | Clear and total occurrences of eligible value references. Each reference counts once regardless of path count. |
| `coverage.symbols` | Clear and total distinct resolved symbols. A symbol is clear only if every eligible use is clear. |
| `coverage.unresolvedSymbols` | References with no declaration identity. These count only toward reference coverage. |
| `findings` | Affected references in source order with location, symbol identity and paths. |
| `origins` | Each source has a snapshot `id`, a cross-revision `key`, a location and a label, with `packageName` when identified. |
| `suppressed` | Counts of suppressed paths and fully cleared references, plus each exception's reason and match count. |

Calculate a percentage as `100 * clear / total` when the denominator is nonzero. File locations are project-relative, use forward slashes and have one-based line and column numbers. Match `paths[].originId` to `origins[].id` within a snapshot. When `exact` is false, the location is the nearest declaration or use the analyzer could identify. For several routes to one origin, the analyzer prefers a structural explanation over an incidental one, then the shortest route in that category.

[Origin exceptions](cli.md#ignore-a-dependency-origin) only suppress indirect paths. `suppressed.paths` counts each waived origin once per reference. `suppressed.rules[].matches` gives that count for one rule. `suppressed.references` counts references with every path waived and no analysis errors. These stay in the denominator and count as clear. Direct `any` references and independent paths remain visible.

## Baseline identity

`projectId` defaults to the nearest named package and the path to the config within that package, such as `package:web:tsconfig.json`. Without a named package it falls back to `path:` plus the display path, which can include `../`. For checkouts with different layouts, set the same unique `projectId` for the same logical project.

`compilerHash` covers selected parsed compiler options, including inherited settings, path aliases and file selection (`files`, `include`, `exclude` and project references). Adding a file that matches an existing glob leaves the selection unchanged. A different explicit file list changes the fingerprint. The [CLI](cli.md#compare-two-revisions-in-ci) compares both identity fields, versions and settings. Changing an exception reason or reordering exceptions leaves the comparison valid.

The [origin policy](cli.md#reject-new-sources-of-any) compares counts for each origin key. Keys describe a declaration's package or project-relative path, enclosing declarations and type position. Line shifts preserve a key. File moves, renames and changes to overloads can change it.

## Analysis boundaries

- Select one project with source files. A solution config that only lists project references needs a separate scan of each child project. Application `.ts`, `.tsx`, `.mts` and `.cts` files contribute uses. Declarations and dependencies can supply types.
- Count value identifiers, member reads and writes, shorthand values and opening or self-closing JSX components. Exclude bindings, object literal keys, import and export specifiers, type-only sites, labels, intrinsic tags, attribute names and closing tags.
- A static bracket member such as `obj['name']` counts like `obj.name`. The span includes quotes or backticks. In `obj[key]`, `key` is a value reference. Numeric indexes do not add a member token.
- Follow the accessible shape after type substitution. An unused generic argument or a removed field in a mapped type can disappear from that shape. Built-in containers expose their contents. Incidental standard-library methods and parameters are skipped.
- The package name comes from the innermost `node_modules` installation or a named ambient module declaration. For path aliases and linked workspaces, only a file location may be available.
- Traversal is bounded at 128 levels and 50,000 edges per root during expansion and path search. A limit, syntax error, missing import or compiler error type can make a scan incomplete. Confirmed findings remain available. Run TypeScript separately for full type checking.
- Findings reflect the compiler's type at each use after narrowing. They cannot establish runtime behavior or trace assignment history.
