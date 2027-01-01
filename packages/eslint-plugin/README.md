# eslint-plugin-hunt-any

[An ESLint plugin for AnyHunt](https://github.com/amhunt/hunt-any) that reports each affected TypeScript reference, even when the code reads a safe field.

```ts
import type { Customer } from 'some-sdk'

export function displayName(customer: Customer) {
  return customer.name
}
```

Suppose the SDK declares `name: string` and `metadata: Record<string, any>`. The rule highlights **`customer`** on the return line and shows the path through `metadata` to `any` in `some-sdk`. The `name` token stays clear.

## Set up typed linting

The plugin supports TypeScript 5.9 or 6.0 and ESLint 9.39 or 10. We recommend Node.js 22.13+ or 24.

```sh
npm install -D eslint-plugin-hunt-any@beta '@typescript-eslint/parser@^8.74'
```

The plugin pins the exact version of the `hunt-any` analyzer it uses. Run `npm install -D hunt-any@beta` separately only if your project also runs the CLI or imports the TypeScript API.

Add the recommended flat config to `eslint.config.mjs`.

```js
import huntAny from 'eslint-plugin-hunt-any'

export default [huntAny.configs.recommended]
```

This enables [typed linting](https://typescript-eslint.io/getting-started/typed-linting/) through the parser's project service for `.ts`, `.tsx`, `.mts` and `.cts` files. Include each linted file in a `tsconfig.json`. If you already have typed linting, add `plugins: { 'hunt-any': huntAny }` and `rules: { 'hunt-any/no-unsafe-reference': 'warn' }` to that config.

## How the rule reports findings

`hunt-any/no-unsafe-reference` reports each affected reference once. A chain like `customer.metadata.raw` can flag multiple tokens. Static bracket members such as `customer['metadata']` count like dot access. Each warning shows up to three paths and counts any additional origins.

Focused mode follows data fields and function signatures, skipping unrelated methods reached through an object. Calls, constructors and JSX components use the signature TypeScript selects, including parameters and results. Passing a function as a value exposes all its overloads. The rule respects narrowing at each use.

By default, the rule skips files ending in `.test`, `.spec`, `.pw`, `.cy` or `.e2e` before their TypeScript extension and files in `test`, `tests` or `__tests__` directories. The parser still needs type information for files you ask ESLint to parse.

## Share settings with the CLI

The plugin reads `mode`, `includeTests` and `ignoreOrigins` from `hunt-any.config.json` beside the project's TypeScript config. For example, if a trusted adapter validates the SDK's metadata, waive indirect paths to that declaration.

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

An exception matches the exact package and declaration label. Direct `any` references and paths to other origins still produce warnings. Run `npx hunt-any scan --json report.json` to review all paths and [suppression counts](https://github.com/amhunt/hunt-any/blob/main/docs/api.md#report-format).

Rule options override individual shared settings. This example includes tests, follows incidental paths and clears any configured exceptions.

```js
import huntAny from 'eslint-plugin-hunt-any'

export default [
  huntAny.configs.recommended,
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    rules: {
      'hunt-any/no-unsafe-reference': [
        'warn',
        { mode: 'exhaustive', includeTests: true, ignoreOrigins: [] },
      ],
    },
  },
]
```

An incomplete analysis produces a separate diagnostic. The rule has no autofix. Restart the ESLint server after changing shared settings or if [dependency changes leave stale diagnostics](https://typescript-eslint.io/troubleshooting/typed-linting/#editor-eslint-reports-become-out-of-date-after-file-changes). Use a fresh [CLI scan](https://github.com/amhunt/hunt-any/blob/main/docs/cli.md) for project coverage and `hunt-any check` for CI.

## Try a local build

Run `npm ci` and `npm run pack:local` in the [AnyHunt repository](https://github.com/amhunt/hunt-any). In your ESLint project, install both resulting tarballs from `dist/` together with `@typescript-eslint/parser@^8.74`.
