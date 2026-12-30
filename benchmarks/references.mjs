import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { analyzeProject, createAnalyzer } from 'hunt-any'
import ts from 'typescript'

const shapes = {
  nested: `interface Customer { name: string; items: readonly { data: { raw: any } }[] }`,
  recursive: `interface Customer { name: string; team: Team }
              interface Team { owner: Customer; metadata: { raw: any } }`,
}
const row = 'void customer.name\n'
const sizes = [500, 5000]
const samples = 500

function checkReport(report, rows) {
  assert.equal(report.complete, true, JSON.stringify(report.issues.slice(0, 3)))
  assert.deepEqual(report.coverage.references, { clear: rows, total: rows * 2 })
  assert.deepEqual(report.coverage.symbols, { clear: 1, total: 2 })
  assert.equal(report.findings.length, rows)
  assert.equal(report.origins.length, 1)
}

async function measure(shape, rows) {
  assert.ok(Object.hasOwn(shapes, shape) && sizes.includes(rows))
  const dir = mkdtempSync(join(tmpdir(), 'hunt-any-benchmark-'))
  try {
    const project = join(dir, 'tsconfig.json')
    const file = join(dir, 'consumer.ts')
    const prefix = `${shapes[shape]}\ndeclare const customer: Customer\n`
    writeFileSync(
      project,
      JSON.stringify({
        compilerOptions: { strict: true, types: [], lib: ['ES2022'], skipLibCheck: true },
        files: ['consumer.ts'],
      }),
    )
    writeFileSync(file, prefix + row.repeat(rows))

    const start = performance.now()
    const report = await analyzeProject({ project })
    const coldMs = performance.now() - start
    const peakMiB = process.resourceUsage().maxRSS / 1024
    checkReport(report, rows)

    const analyzer = createAnalyzer({ project })
    checkReport(analyzer.scan(), rows)
    const { expandedTypes } = analyzer.stats()
    assert.ok(expandedTypes > 0)
    const latencies = []
    for (let i = 0; i < samples; i++) {
      const affected = i % 2 === 0
      const line = Math.floor((i * (rows - 1)) / (samples - 1))
      const offset = prefix.length + line * row.length + row.indexOf(affected ? 'customer' : 'name')
      const before = performance.now()
      const inspection = analyzer.inspectReference({ file, offset })
      latencies.push((performance.now() - before) * 1000)
      assert.equal(inspection?.status, affected ? 'affected' : 'clear')
    }
    assert.equal(
      analyzer.stats().expandedTypes,
      expandedTypes,
      'Inspections expanded previously scanned types',
    )
    latencies.sort((a, b) => a - b)
    const percentile = p => Number(latencies[Math.ceil(samples * p) - 1].toFixed(2))
    return {
      shape,
      references: rows * 2,
      expandedTypes,
      coldMs: Number(coldMs.toFixed(1)),
      peakMiB: Number(peakMiB.toFixed(1)),
      p50Us: percentile(0.5),
      p95Us: percentile(0.95),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[2] === '--worker') {
  console.log(JSON.stringify(await measure(process.argv[3], Number(process.argv[4]))))
} else {
  // A fresh process for each size keeps the peak RSS independent of earlier runs.
  console.log(`Node ${process.version}, TypeScript ${ts.version}, ${process.platform}/${process.arch}`)
  const results = []
  for (const shape of Object.keys(shapes)) {
    const runs = sizes.map(rows => {
      const args = [fileURLToPath(import.meta.url), '--worker', shape, String(rows)]
      return JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8' }))
    })
    assert.equal(runs[0].expandedTypes, runs[1].expandedTypes, `Repeated uses expanded more ${shape} types`)
    results.push(...runs)
  }
  console.table(results)
}
