# AnyHunt

[`hunt-any`](https://github.com/amhunt/hunt-any) finds TypeScript references that expose `any` through a nested field or function signature, including types defined by dependencies.

```ts
interface Customer {
  name: string
  metadata: Record<string, any>
}

function displayName(customer: Customer) {
  return customer.name
}
```

The read of `name` is clear. The reference to `customer` on that same line exposes `customer → metadata → [string] → any`. AnyHunt groups affected references by the source of the type.

## Install

Use Node.js 20.19 or later and TypeScript 5.9 or 6.0. To try the planned `0.3.0-beta.0` before publication, run `npm ci` and `npm run pack:local` in the [repository](https://github.com/amhunt/hunt-any). Install the resulting archive in your TypeScript project.

```sh
npm install -D /path/to/hunt-any/dist/hunt-any-0.3.0-beta.0.tgz
```

After the beta is published, install it with `npm install -D hunt-any@beta`.

## Scan a project

```sh
npx hunt-any -v
npx hunt-any scan --project . --json base.json
```

`--project` accepts a TypeScript config file or a directory containing `tsconfig.json`. The default **focused** mode checks direct `any` and nested paths through data, parameters and results. It includes unread fields from dependencies. Calls, constructors and JSX components use the signature TypeScript selects. Function values expose all overloads. Static bracket members such as `customer['name']` count like dot access.

By default, AnyHunt skips files ending in `.test`, `.spec`, `.pw`, `.cy` or `.e2e` before their TypeScript extension and files in `test`, `tests` or `__tests__` directories. Use `--include-tests` to include them. Choose `--mode exhaustive` to follow incidental paths through unrelated methods, namespaces and framework metadata.

The two scores count clear references and clear symbols separately. Each reference counts once regardless of how many paths lead to `any`. A symbol is clear only if all its eligible uses are clear. Unresolved symbols stay outside symbol coverage. Declaration files and dependencies can supply types without contributing references.

## Check a change

After changing your project or a dependency, run `npx hunt-any check --baseline base.json`. Without a configured policy this rejects a drop in either percentage. To set independent checks, save `hunt-any.config.json` beside `tsconfig.json` before scanning both revisions.

```json
{
  "references": { "minimum": 98.5, "preventDecrease": true },
  "symbols": { "minimum": 95 },
  "origins": { "preventNew": true }
}
```

`origins.preventNew` catches a new source of `any` even when every affected reference already had a warning. The same file can set `mode`, `includeTests`, `projectId` and [`ignoreOrigins`](https://github.com/amhunt/hunt-any/blob/main/docs/cli.md#ignore-a-dependency-origin). An exception can suppress indirect paths to one dependency member. Direct `any` references remain visible. The JSON report records suppression counts and reasons.

A complete `scan` succeeds even with findings. Exit code 0 means success, 1 a failed policy, and 2 an invalid or incomplete result. Resolve syntax and missing dependency errors before comparing coverage. Both schema and analysis versions are **3**. Regenerate older baselines with the same project identity, compiler settings and scope. See the [CLI guide](https://github.com/amhunt/hunt-any/blob/main/docs/cli.md) and [CI recipe](https://github.com/amhunt/hunt-any/blob/main/docs/ci.md).

## TypeScript API

```ts
import { analyzeProject, createAnalyzer } from 'hunt-any'

const report = await analyzeProject({ project: '.' })
if (!report.complete) throw new Error(JSON.stringify(report.issues))
console.log(report.coverage, report.suppressed)

const session = createAnalyzer({ project: '.' })
const first = session.scan().findings[0]
if (first) {
  console.log(session.inspectReference({ file: first.file, offset: first.start }))
}
```

Reuse a session within one snapshot. Recreate it after changing files, settings or dependencies. Offsets are zero-based UTF-16 positions. Lines and columns start at one.

The analyzer uses the type at each reference after narrowing. It cannot trace historical assignments or validate runtime data. See the [API reference](https://github.com/amhunt/hunt-any/blob/main/docs/api.md) or add [`eslint-plugin-hunt-any`](https://github.com/amhunt/hunt-any/tree/main/packages/eslint-plugin) for editor diagnostics.
