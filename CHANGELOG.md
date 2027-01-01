# Changelog

## 0.3.0-beta.0 (2027-01-01)

First public beta on npm. Install [`hunt-any@beta`](https://www.npmjs.com/package/hunt-any/v/0.3.0-beta.0) for the CLI and TypeScript API or [`eslint-plugin-hunt-any@beta`](https://www.npmjs.com/package/eslint-plugin-hunt-any/v/0.3.0-beta.0) for typed ESLint diagnostics.

- Keep AnyHunt as the project name. Use `hunt-any` for the CLI and core package, `eslint-plugin-hunt-any` for the plugin and `hunt-any/no-unsafe-reference` for the rule. Rename any local prototype configuration to `hunt-any.config.json`.
- Recognize the same source after a discriminated union is reordered. Track distinct unsafe variants independently.
- Allow documented exceptions for indirect paths to exact dependency members. Report suppressed paths and unused exceptions while keeping direct reads visible.
- Inspect static bracket names and the selected JSX signature. Use the same reference spans in the CLI, API and ESLint.
- Reject comparisons across projects, compiler settings, file selection or exception sets. Regenerate both reports for schema and analysis version 3.
- Accept project directories, validate policy keys during scans, print paths relative to the terminal and expose `--version`.

## 0.2.0 (unreleased)

- Resolve overloads and generic type arguments at call and constructor sites. Keep all signatures for ordinary function values.
- Default to focused mode with tests excluded. Use `--mode exhaustive` for incidental paths and `--include-tests` to include tests. The API and ESLint rule expose both options.
- Detect new sources with `origins.preventNew`, even at unchanged coverage. Regenerate baselines for report and analysis versions 2.
- Attribute string-indexed SDK fields and explicit generic calls more precisely. Recognize repeated optional mappings when traversing recursive types.

## 0.1.0 (unreleased)

- Find direct and nested `any` at TypeScript value references. Follow fields, containers, function parameters, callbacks, overloads and results through local and dependency types.
- Report paths to source locations and label approximate origins. Keep separate coverage counts for references and resolved symbols.
- Add the `hunt-any scan` and `hunt-any check` commands, JSON reports, independent coverage minimums and regression checks.
- Expose `analyzeProject`, `createAnalyzer` and `analyzeFile` to TypeScript integrations. Add the typed `hunt-any/no-unsafe-reference` rule and recommended ESLint flat config.
- Include a sample SDK, an installation smoke test and benchmarks for nested and recursive types.

The initial implementation scans one TypeScript 5.9 or 6.0 project at a time. It evaluates resolved types at use sites. See [analysis boundaries](docs/api.md#analysis-boundaries) for incomplete scans, standard library handling and limits.
