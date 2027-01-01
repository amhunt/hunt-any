# AnyHunt

Find the `any` hidden behind a TypeScript reference, follow it to its source, and measure how much code it affects.

```ts
interface Customer {
  name: string
  metadata: Record<string, any>
}

function displayName(customer: Customer) {
  return customer.name
}
```

Reading `name` is safe. The **`customer`** identifier still exposes `any` through another field. AnyHunt highlights that token and explains the path, even if no one ever reads `metadata`.

```text
customer → metadata → [string] → any
```

The CLI, TypeScript API and ESLint rule share a single analyzer. Fixing one field can clear findings across many files.

## Try the beta

Install [`hunt-any` from npm](https://www.npmjs.com/package/hunt-any) in a TypeScript 5.9 or 6.0 project with a `tsconfig.json`. Use `@beta` to follow beta releases.

```sh
npm install -D hunt-any@beta
npx hunt-any scan
```

`hunt-any` provides the CLI and TypeScript API without requiring ESLint. If you only want editor diagnostics, install [the ESLint plugin](#use-the-packages) on its own. It depends on the matching version of the analyzer.

## Run the demo from source

Use Node.js 22.13+ or 24 and npm.

```sh
git clone https://github.com/amhunt/hunt-any.git
cd hunt-any
npm ci
npm run demo
```

The [example](fixtures/sdk/app.ts) imports a declaration from a simulated SDK. The two parameters have the same type. Each read of `name` is clear, but every reference to the enclosing customer carries the nested `any`.

```text
return current.name === previous.name ? null : current.name
       ^^^^^^^          ^^^^^^^^               ^^^^^^^
```

The report groups all three references under one declaration.

```text
some-sdk  Customer.metadata  (fixtures/sdk/sdk.d.ts:4:30)
  3 references, 2 symbols
  fixtures/sdk/app.ts:4:10  current → metadata → [string] → any  [structural]
```

| Metric | Clear | Total | Coverage |
| --- | ---: | ---: | ---: |
| Identifier references | 3 | 6 | 50.00% |
| Distinct symbols | 1 | 3 | 33.33% |

Try changing `any` to `unknown` in [the SDK declaration](fixtures/sdk/sdk.d.ts). Both scores become 100% without changing the consumer. In a real project, choose a field type that matches the data and narrow unknown values before use.

## A real example from svg-to-3d

In [svg-to-3d at `caf6aed`](https://github.com/amhunt/svg-to-3d/tree/caf6aed91da1d5e27bafaf64fd9706a3ee6ed7a0), a [box validator](https://github.com/amhunt/svg-to-3d/blob/caf6aed91da1d5e27bafaf64fd9706a3ee6ed7a0/src/stainedGlass/prompt.ts#L227-L234) accepts `value: unknown`. One of its checks looks routine.

```ts
if (!Array.isArray(value) || value.length !== 4) {
  // Reject malformed boxes.
}
```

On the right side of `||`, TypeScript has narrowed `value` to `any[]`. The length is a number, but the elements handed to `.map()` are now `any`. AnyHunt points to the second `value`.

```text
src/stainedGlass/prompt.ts:228:32  value → [number] → any  [structural]
```

In a temporary checkout, we replaced the five `Array.isArray` calls in `prompt.ts` with a guard that keeps each element unknown until the code checks it.

```ts
const isUnknownArray = (value: unknown): value is unknown[] => Array.isArray(value)
```

| Scan | Affected references | Reference coverage | Symbol coverage |
| --- | ---: | ---: | ---: |
| Original commit | 18 | 13,209 / 13,227 (99.86%) | 3,596 / 3,603 (99.81%) |
| With the guard | 1 | 13,224 / 13,225 (99.99%) | 3,604 / 3,605 (99.97%) |

The edited copy passed type checking. The remaining finding was in [a separate array check in layout.ts](https://github.com/amhunt/svg-to-3d/blob/caf6aed91da1d5e27bafaf64fd9706a3ee6ed7a0/src/stainedGlass/layout.ts#L275-L280). These findings show where TypeScript loses information. The validator already checks its inputs at runtime.

To reproduce the first row, install the dependencies at the linked commit with `npm ci`, add the same analyzer version with `npm install --no-save hunt-any@0.3.0-beta.0`, and run `npx hunt-any scan -p tsconfig.build.json`. Both runs used TypeScript 5.9.3 in focused mode with tests excluded. The 68 references without a resolved symbol count toward reference coverage only.

## Scan another project

Use `-p` to select a TypeScript configuration file or directory. Install the target project's dependencies first so the compiler can resolve its imports.

```sh
npx hunt-any scan -p ../app --json base.json
# Run the next command after changing the project or a dependency.
npx hunt-any check -p ../app --baseline base.json
```

`scan` shows the largest sources, affected counts and an example path. The JSON includes each individual location. `check` with a baseline and no policy rejects a drop in either percentage. Set a separate minimum or regression rule for each metric in `hunt-any.config.json`.

```json
{
  "references": { "minimum": 98.5, "preventDecrease": true },
  "symbols": { "minimum": 95 },
  "origins": { "preventNew": true }
}
```

Exit code **0** indicates success, **1** a failed coverage check and **2** an invalid comparison or incomplete scan. Baselines must match the project, compiler, file selection and analysis settings. Use [the CLI guide](docs/cli.md) and [pull request example](docs/ci.md) for CI integration.

The optional `origins.preventNew` check catches a new source of `any` even when all affected uses already had warnings. For example, adding `billing: any` to a customer that already has `metadata: any` can leave both percentages unchanged. Regenerate earlier baselines with the same compiler, mode and test setting.

## Choose what to inspect

The default **focused** mode reports direct and structural paths to `any`, including unread fields from dependencies. It uses the selected signature of a call, constructor or JSX component. Passing an overloaded function as a value exposes all its overloads. Both `customer.metadata` and `customer['metadata']` inspect the same field. Choose **exhaustive** to include incidental paths through unrelated methods, namespaces and framework metadata as well.

If a dependency field causes noise, add an exact exception to `hunt-any.config.json` next to your TypeScript config. Copy the package and member names from the report.

```json
{
  "ignoreOrigins": [
    { "package": "some-sdk", "member": "Customer.metadata", "reason": "Validated by our SDK adapter" }
  ]
}
```

Exceptions suppress indirect paths only. Direct `any` reads and paths to other sources remain visible. The CLI reports how many paths and references were suppressed and flags unused exceptions.

Test files are opt-in in both modes. Use `--include-tests` for files ending in `.test`, `.spec`, `.pw`, `.cy` or `.e2e` before their TypeScript extension and files in `test`, `tests` or `__tests__` directories. The API and ESLint rule accept `{ mode: 'exhaustive', includeTests: true }` for a full audit.

```sh
npx hunt-any scan --mode exhaustive --include-tests --json audit.json
```

## Use the packages

**CLI and [TypeScript API](docs/api.md)**

Install `hunt-any@beta` directly if you run project scans in CI or import the API.

```ts
import { analyzeProject, createAnalyzer } from 'hunt-any'

const report = await analyzeProject({ project: 'tsconfig.json' })
console.log(report.coverage, report.findings[0]?.paths)

const session = createAnalyzer({ project: 'tsconfig.json' })
const result = session.inspectReference({ file: 'src/profile.ts', offset: 150 })
```

**[ESLint flat config](packages/eslint-plugin/README.md)**

For an ESLint 9.39 or 10 project, install [the plugin](https://www.npmjs.com/package/eslint-plugin-hunt-any) and parser. The plugin pins its dependency on `hunt-any` to the exact version it was tested with.

```sh
npm install -D eslint-plugin-hunt-any@beta '@typescript-eslint/parser@^8.74'
```

```js
import huntAny from 'eslint-plugin-hunt-any'

export default [huntAny.configs.recommended]
```

The `hunt-any/no-unsafe-reference` rule reports **each affected reference** in the linted file. It uses the existing typed program. CI should run a fresh project scan, particularly after an SDK change.

## What counts

- The analyzer inspects the type TypeScript sees at each value use. It follows fields, index values, arrays, tuples, union and intersection members, public function parameters, callbacks, overloads and results. Type narrowing can make an individual use clear.
- Imported declarations contribute to findings. Only application references count toward coverage. A new local binding is a separate symbol. Import aliases refer to the same underlying symbol. A symbol is clear only if every eligible use is clear.
- An identifier can lead to multiple origins. It counts once in coverage and gets one ESLint diagnostic. Each source group includes the affected identifier, so group counts can overlap.
- `unknown` is clear. A later use of a `string` variable assigned from `any` stays clear. AnyHunt examines resolved types and does not trace runtime value history.
- A clean score only describes the inspected reference set. It does not establish runtime safety. Read [analysis boundaries](docs/api.md#analysis-boundaries) before choosing a threshold.

## Development

To test a local build in another project, run `npm ci` and `npm run pack:local` in this repository. Install the core tarball from `dist/` for the CLI and API, or install both tarballs together to test the plugin.

`npm run verify` builds both packages, runs tests, installs the tarballs in a temporary project and checks an SDK upgrade and revert. `npm run benchmark` measures repeated scans and reference lookups. See the [benchmark guide](docs/benchmark.md), [contributor guide](CONTRIBUTING.md), [release guide](docs/releasing.md) and [changelog](CHANGELOG.md).

[MIT license](LICENSE)
