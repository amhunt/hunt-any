import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkCoverage, parseBaseline, parsePolicy } from '../dist/cli/policy.js'
import { renderReport } from '../dist/cli/terminal.js'

const cli = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url))
const coverage = {
  references: { clear: 29, total: 100 },
  symbols: { clear: 1, total: 2 },
  unresolvedSymbols: 0,
}
const report = {
  schemaVersion: 3,
  analysisVersion: 3,
  projectId: 'app',
  compilerHash: 'hash',
  typescriptVersion: '6.0.3',
  project: 'tsconfig.json',
  settings: {
    mode: 'focused',
    includeTests: false,
    maxDepth: 128,
    maxEdges: 50000,
    signatures: 'parameters-and-results',
    dependencies: 'include-types',
  },
  complete: true,
  issues: [],
  findings: [],
  origins: [],
  coverage,
  sourceHashes: {},
}

test('a misspelled or empty policy cannot silently disable checks', () => {
  for (const input of [
    null,
    [],
    { reference: {} },
    { references: { min: 80 } },
    { symbols: { preventDecrease: 'true' } },
    {},
    { references: {} },
    { references: { preventDecrease: false } },
    { origins: {} },
    { origins: { preventNew: false } },
    { origins: { preventNew: 1 } },
    { origins: { preventDecrease: true } },
    { origins: { preventNew: true, preventNeww: true } },
    ...[-1, 101, Infinity, NaN, null, '90'].map(minimum => ({ symbols: { minimum } })),
  ])
    assert.throws(() => parsePolicy(input))
  assert.deepEqual(parsePolicy({ references: { minimum: 0 } }), { references: { minimum: 0 } })
})

test('baseline checks require compatible complete scans and valid integer counts', () => {
  const { references, symbols } = coverage
  assert.deepEqual(parseBaseline(report, report), {
    references,
    symbols,
    originCount: 0,
    newOrigins: [],
    impact: new Map(),
  })
  for (const changed of [
    { complete: false },
    { schemaVersion: 1 },
    { analysisVersion: 1 },
    { typescriptVersion: '5.9.2' },
    { projectId: 'different' },
    { compilerHash: 'other' },
    { coverage: {} },
    { settings: undefined },
    { origins: undefined },
    { origins: [{}] },
    { origins: [{ id: 'x', key: '' }] },
    {
      origins: [
        { id: 'x', key: 'a' },
        { id: 'x', key: 'b' },
      ],
    },
    { settings: { ...report.settings, maxDepth: 12 } },
    { settings: { ...report.settings, mode: 'exhaustive' } },
    { settings: { ...report.settings, includeTests: true } },
    ...[
      { clear: -1, total: 1 },
      { clear: 1.2, total: 3 },
      { clear: 3, total: 2 },
      { clear: 0, total: '3' },
    ].map(bad => ({ coverage: { ...coverage, references: bad } })),
  ])
    assert.throws(() => parseBaseline({ ...report, ...changed }, report))
})

test('origin checks compare occurrences per key and cannot trade one source for another', () => {
  const origin = (id, key) => ({ id, key, label: key, file: 'test.ts', line: 1, column: 10 })
  const base = { ...report, origins: [origin('a', 'old'), origin('b', 'same'), origin('c', 'same')] }
  const current = {
    ...report,
    origins: [origin('d', 'same'), origin('e', 'same'), origin('f', 'same'), origin('g', 'other')],
  }
  const result = parseBaseline(base, current)
  assert.deepEqual(
    result.newOrigins.map(o => o.id),
    ['f', 'g'],
  )
  const policy = parsePolicy({ origins: { preventNew: true } })
  assert.throws(() => checkCoverage(coverage, policy), /origins.preventNew requires --baseline/)
  assert.match(checkCoverage(coverage, policy, result)[0], /2 new origins/)
  assert.deepEqual(checkCoverage(coverage, policy, parseBaseline(current, base)), [
    '1 new origin of any, including old (test.ts:1:10)',
  ])
  const disabled = parsePolicy({ origins: { preventNew: false }, symbols: { minimum: 0 } })
  assert.deepEqual(checkCoverage(coverage, disabled, result), [])
})

test('new origin impact separates edited files from previously clear and already affected positions', () => {
  const finding = (file, start) => ({ file, start, paths: [{ originId: 'new' }] })
  const base = {
    ...report,
    sourceHashes: { 'app.ts': 'same', 'changed.ts': 'old' },
    findings: [finding('app.ts', 2)],
  }
  const current = {
    ...report,
    sourceHashes: { 'app.ts': 'same', 'changed.ts': 'edited', 'added.ts': 'added' },
    origins: [{ id: 'new', key: 'new' }],
    findings: [finding('app.ts', 2), finding('app.ts', 5), finding('changed.ts', 8), finding('added.ts', 3)],
  }
  assert.deepEqual(parseBaseline(base, current).impact.get('new'), { previouslyClear: 1, unmatched: 2 })
})

test('each metric can fail either check, even if the other metric improved', () => {
  const policy = parsePolicy({
    references: { minimum: 29, preventDecrease: true },
    symbols: { minimum: 50, preventDecrease: true },
  })
  assert.deepEqual(checkCoverage(coverage, policy, coverage), [])
  const different = { references: { clear: 30, total: 100 }, symbols: { clear: 1, total: 3 } }
  const failures = checkCoverage(different, policy, coverage)
  assert.equal(failures.length, 2)
  assert.match(failures[0], /symbols.*minimum/)
  assert.match(failures[1], /symbols.*decreased/)
  assert.deepEqual(checkCoverage(different, { references: policy.references }, coverage), [])
  assert.match(checkCoverage(coverage, policy, different)[0], /references.*decreased/)
})

test('never compare rounded display values or silently accept missing denominators', () => {
  const policy = { references: { minimum: 99, preventDecrease: true } }
  const base = { ...coverage, references: { clear: 99_000, total: 100_000 } }
  const current = { ...coverage, references: { clear: 98_999, total: 100_000 } }
  assert.equal(checkCoverage(current, policy, base).length, 2)
  const comparison = parseBaseline({ ...report, coverage: base }, report)
  assert.match(renderReport({ ...report, coverage: current }, 10, policy, comparison), /99\.00%.*99\.00%/)
  const empty = { ...coverage, references: { clear: 0, total: 0 } }
  assert.throws(() => checkCoverage(current, policy), /--baseline/)
  assert.throws(() => checkCoverage(empty, policy, base), /No eligible references.*--project/)
  assert.throws(
    () => checkCoverage(current, policy, empty),
    /No eligible references.*references.preventDecrease/,
  )
  assert.throws(
    () => checkCoverage({ ...coverage, symbols: { clear: 0, total: 0 } }, { symbols: { minimum: 0 } }),
    /No eligible symbols.*resolved symbols/,
  )
  assert.deepEqual(checkCoverage(empty, { symbols: { minimum: 50 } }), [])
})

test('the terminal ranks distinct origins, keeps each location once per source and honors --limit', () => {
  const origin = id => ({
    id,
    key: id,
    label: id,
    packageName: 'my-sdk',
    file: 'sdk.d.ts',
    line: 1,
    column: 2,
  })
  const path = originId => ({
    originId,
    segments: ['current', originId, 'any'],
    classification: 'structural',
  })
  const finding = { file: 'app.ts', symbolId: 'current', line: 10, column: 3 }
  const current = {
    ...report,
    origins: [origin('minor'), origin('major')],
    findings: [
      { ...finding, paths: [path('minor'), path('minor'), path('major')] },
      { ...finding, line: 11, paths: [path('major')] },
    ],
  }
  const output = renderReport(current, 1)
  assert.match(output, /2 affected references from 2 origins/)
  assert.match(output, /my-sdk  major/)
  assert.match(output, /2 references, 1 symbol/)
  assert.match(output, /app.ts:10:3  current → major → any/)
  assert.doesNotMatch(output, /minor/)
  assert.match(output, /1 more origin/)
  const base = parseBaseline({ ...report, origins: [origin('major')] }, current)
  const diff = renderReport(current, 1, undefined, base)
  assert.match(diff, /NEW  my-sdk  minor/)
  assert.match(diff, /1 reference, 1 symbol/)
  assert.match(diff, /\[structural\]/)
  assert.doesNotMatch(diff, /major/)
})

function invoke(cwd, expectedCode, ...args) {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: 'utf8',
  })
  assert.ifError(error)
  assert.equal(status, expectedCode, [args.join(' '), stdout, stderr].join('\n'))
  return { stdout, stderr }
}

test('scan and check detect a change confined to an SDK, and keep stdout valid JSON', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'cli-sdk-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const write = (file, text) => writeFileSync(join(cwd, file), text)
  const sdk = 'node_modules/tiny-sdk'
  mkdirSync(join(cwd, sdk), { recursive: true })
  write(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: { module: 'NodeNext', strict: true, types: [], skipLibCheck: true, target: 'ES2022' },
      files: ['app.ts'],
    }),
  )
  write(
    'app.ts',
    `import type { Customer } from 'tiny-sdk'
    export function diff(current: Customer, previous: Customer) {
      return current.name === previous.name ? null : current.name
    }`,
  )
  write(`${sdk}/package.json`, JSON.stringify({ name: 'tiny-sdk', types: 'index.d.ts' }))
  const update = type =>
    write(
      `${sdk}/index.d.ts`,
      `export interface Customer {
    name: string
    metadata: Record<string, ${type}>
  }`,
    )
  update('unknown')
  invoke(cwd, 0, 'scan', '--json', 'base.json')
  const base = JSON.parse(readFileSync(join(cwd, 'base.json'), 'utf8'))
  assert.deepEqual(base.coverage.references, { clear: 6, total: 6 })
  assert.deepEqual(base.coverage.symbols, { clear: 3, total: 3 })

  update('any')
  const { stdout, stderr } = invoke(cwd, 1, 'check', '--baseline', 'base.json', '--json', '-')
  const head = JSON.parse(stdout)
  assert.deepEqual(head.coverage.references, { clear: 3, total: 6 })
  assert.deepEqual(head.coverage.symbols, { clear: 1, total: 3 })
  assert.match(stderr, /references.*decreased/)
  assert.match(stderr, /symbols.*decreased/)

  write('policy.json', JSON.stringify({ references: { minimum: 50 } }))
  const pass = invoke(cwd, 0, 'check', '--config', 'policy.json', '--baseline', 'base.json')
  assert.match(pass.stdout, /tiny-sdk/)
  assert.match(pass.stdout, /3 previously clear/)
  assert.match(pass.stdout, /PASS/)

  write('hunt-any.config.json', JSON.stringify({ symbols: { minimum: 34 } }))
  const floor = invoke(cwd, 1, 'check', '--limit', '0')
  assert.match(floor.stderr, /symbols.*34% minimum/)
  assert.doesNotMatch(floor.stdout, /tiny-sdk/)

  write('app.ts', "import { missing } from './missing.js'\nvoid missing\n")
  const partial = invoke(cwd, 2, 'scan', '--json', '-')
  assert.equal(JSON.parse(partial.stdout).complete, false)
  assert.match(partial.stderr, /incomplete/)
})

test('a new SDK origin fails CI even when every affected reference was already flagged', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'cli-origins-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const write = (file, text) => writeFileSync(join(cwd, file), text)
  const sdk = 'node_modules/tiny-sdk'
  mkdirSync(join(cwd, sdk), { recursive: true })
  write(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: { strict: true, module: 'NodeNext', lib: ['es5'], types: [] },
      files: ['app.ts', 'app.test.ts'],
    }),
  )
  write(
    'app.ts',
    `import type { Customer } from 'tiny-sdk'
    export function diff(current: Customer, previous: Customer) {
      return current.name === previous.name ? null : current.name
    }`,
  )
  write('app.test.ts', 'declare const testOnly: any; void testOnly')
  write(`${sdk}/package.json`, JSON.stringify({ name: 'tiny-sdk', types: 'index.d.ts' }))
  const update = (type, padding = '') =>
    write(
      `${sdk}/index.d.ts`,
      `${padding}export interface Customer {
    name: string
    metadata: any
    billing: ${type}
  }`,
    )
  update('unknown')
  invoke(cwd, 0, 'scan', '--json', 'base.json')
  const base = JSON.parse(readFileSync(join(cwd, 'base.json'), 'utf8'))
  assert.equal(base.settings.mode, 'focused')
  assert.equal(base.settings.includeTests, false)
  assert.equal(base.findings.length, 3)
  const full = JSON.parse(
    invoke(cwd, 0, 'scan', '--include-tests', '--mode', 'exhaustive', '--json', '-').stdout,
  )
  assert.equal(full.settings.mode, 'exhaustive')
  assert.equal(full.settings.includeTests, true)
  assert.ok(full.findings.some(f => f.file === 'app.test.ts'))
  assert.match(invoke(cwd, 2, 'scan', '--mode', 'unknown').stderr, /--mode/)
  const run = (code, ...args) => invoke(cwd, code, 'check', '--baseline', 'base.json', ...args)
  assert.match(run(2, '--include-tests').stderr, /Incompatible baseline/)
  assert.match(run(2, '--mode', 'exhaustive').stderr, /Incompatible baseline/)
  update('any')
  // With no policy, passing a baseline alone still only gates the two percentages.
  assert.match(run(0).stdout, /1 new origin/)
  write('hunt-any.config.json', JSON.stringify({ origins: { preventNew: true } }))
  assert.match(invoke(cwd, 2, 'check').stderr, /origins.preventNew requires --baseline/)
  const failure = run(1, '--limit', '1')
  assert.match(failure.stdout, /NEW  tiny-sdk  Customer\.billing/)
  assert.match(failure.stdout, /3 references, 2 symbols/)
  assert.match(failure.stdout, /0 previously clear/)
  const { stdout, stderr } = run(1, '--json', '-')
  assert.deepEqual(JSON.parse(stdout).coverage, base.coverage)
  assert.match(stderr, /FAIL.*1 new origin.*Customer\.billing/)
  update('unknown', '\n// moved\n\n')
  assert.match(run(0).stdout, /0 new origins/)
  write('app.ts', "import { missing } from './missing.js'\nvoid missing\n")
  const partial = run(2)
  assert.match(partial.stderr, /incomplete/)
  assert.doesNotMatch(partial.stdout, /new origins|PASS/)
})

test('version, help, project directories and config discovery work from the parent directory', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'cli-dir-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const { name, version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  for (const flag of ['-v', '--version']) {
    assert.equal(invoke(cwd, 0, flag).stdout.trim(), name + ' ' + version)
  }
  const help = invoke(cwd, 0, '--help').stdout
  assert.match(help, /hunt-any scan -p/)
  assert.match(help, /hunt-any check .*--baseline/)
  mkdirSync(join(cwd, 'app'))
  const write = (file, text) => writeFileSync(join(cwd, 'app', file), text)
  write('tsconfig.json', JSON.stringify({ compilerOptions: { types: [], lib: ['es5'] } }))
  write('demo.ts', 'declare const value: { data: any }; void value')
  write('hunt-any.config.json', '{"origins":{"preventNeww":true}}')
  assert.match(invoke(cwd, 2, 'scan', '-p', 'app').stderr, /origins.preventNeww/)
  write('hunt-any.config.json', '{"origins":{"preventNew":true}}')
  const output = invoke(cwd, 0, 'scan', '-p', 'app', '--json', 'report.json')
  assert.match(output.stdout, /app\/demo\.ts:1:/)
  const data = JSON.parse(readFileSync(join(cwd, 'report.json'), 'utf8'))
  assert.equal(data.findings[0].file, 'demo.ts')
  invoke(cwd, 0, 'check', '-p', 'app/tsconfig.json', '--baseline', 'report.json')
  write('demo.ts', 'declare const value: { data: any; another: any }; void value')
  const failure = invoke(cwd, 1, 'check', '-p', 'app', '--baseline', 'report.json', '--json', '-')
  assert.match(failure.stderr, /app\/demo\.ts:1:/)
  assert.equal(JSON.parse(failure.stdout).origins.length, 2)
})
