# Measuring repeated references

Run these commands at the workspace root after installing dependencies.

```sh
npm run build
npm run benchmark
```

The [benchmark](../benchmarks/references.mjs) runs four temporary TypeScript projects, each in its own Node process. It prints the Node and TypeScript versions, platform and architecture alongside the results.

Each project repeats `void customer.name` 500 or 5,000 times. Every line contributes two references. The `customer` identifier exposes an unread `any` field, while `name` has type `string`.

- The **nested** project exposes `customer.items[number].data.raw` through a readonly array.
- The **recursive** project exposes `customer.team.metadata.raw`. The team's `owner` points back to the customer.

Both projects must report one origin, one clear symbol out of two and exactly half of all references clear. Increasing the reference count tenfold must leave the number of expanded types unchanged. Inspecting references after a scan must also reuse that work. The command exits with an error if these checks fail.

## Reading the measurements

| Column | What it measures |
| --- | --- |
| `references` | Eligible identifier uses in the generated project. |
| `expandedTypes` | Types expanded by a session's first scan. |
| `coldMs` | Milliseconds for one `analyzeProject` call in a fresh process. Timing starts after module loading and fixture setup. |
| `peakMiB` | Peak resident memory of the process through the cold scan, including Node and TypeScript. |
| `p50Us`, `p95Us` | Median and 95th percentile in microseconds for 500 calls to `inspectReference` after a separate session has scanned the file. Queries alternate between affected and clear tokens across the file. |

Use several runs on the same machine and compiler version to compare changes. The timings include analysis of a single synthetic file. Editor queries use an unchanged project. Try a representative project separately to measure the cost of dependency resolution, edits and large type graphs.
