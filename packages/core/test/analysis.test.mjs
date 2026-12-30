import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { analyzeProject, createAnalyzer } from '../dist/index.js'

function project(t, source, extra = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hunt-any-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const write = (name, body) => {
    const filename = join(dir, name)
    mkdirSync(dirname(filename), { recursive: true })
    writeFileSync(filename, body)
  }
  write(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: {
        strict: true,
        skipLibCheck: true,
        types: [],
        target: 'ES2022',
        module: 'NodeNext',
        lib: ['es2022'],
      },
      files: ['main.ts'],
    }),
  )
  write('main.ts', source)
  for (const [name, body] of Object.entries(extra)) write(name, body)
  return { file: 'main.ts', project: join(dir, 'tsconfig.json'), write }
}

function check(report, names) {
  assert.deepEqual(report.issues, [])
  assert.equal(report.complete, true)
  assert.deepEqual(
    report.findings.map(f => f.name),
    names,
  )
  const origins = new Set(report.origins.map(o => o.id))
  for (const finding of report.findings) {
    assert.ok(finding.paths.length)
    for (const path of finding.paths) {
      assert.equal(path.segments[0], finding.name)
      assert.equal(path.segments.at(-1), 'any')
      assert.ok(origins.has(path.originId))
    }
  }
}

test('the example SDK has a single source and three precise, inspectable references', async () => {
  const dir = import.meta.dirname
  const analyzer = createAnalyzer({ project: join(dir, '../../../fixtures/sdk/tsconfig.json') })
  const report = analyzer.scan()
  check(report, ['current', 'previous', 'current'])
  assert.deepEqual(report.coverage, {
    references: { clear: 3, total: 6 },
    symbols: { clear: 1, total: 3 },
    unresolvedSymbols: 0,
  })
  assert.equal(report.origins.length, 1)
  assert.equal(report.origins[0].exact, true)
  assert.equal(report.origins[0].label, 'Customer.metadata')
  assert.equal(report.origins[0].file, 'sdk.d.ts')
  assert.equal(report.origins[0].packageName, 'some-sdk')
  assert.deepEqual(report.findings[0].paths[0].segments, ['current', 'metadata', '[string]', 'any'])
  const look = offset => analyzer.inspectReference({ file: 'app.ts', offset })
  for (const f of report.findings) {
    assert.deepEqual(look(f.start), { status: 'affected', finding: f, origins: report.origins })
    assert.equal(look(f.end - 1).status, 'affected')
    assert.equal(look(f.end), null)
    assert.equal(look(f.end + 1).status, 'clear')
  }
  assert.equal(look(0), null)
  assert.equal(look(-1), null)
  assert.throws(() => analyzer.inspectReference({ file: 'missing.ts', offset: 0 }), /outside/)
  assert.deepEqual(analyzer.scan(), report)
})

test('attributes a nested installation to the innermost scoped package', async t => {
  const { project: config } = project(
    t,
    `
    import type { User } from 'outer'
    declare const user: User
    void user.id
  `,
    {
      'node_modules/outer/index.d.ts': "export type { User } from '@vendor/sdk'",
      'node_modules/outer/node_modules/@vendor/sdk/index.d.ts':
        'export interface User { id: string; raw: any }',
    },
  )
  const report = await analyzeProject({ project: config })
  check(report, ['user'])
  assert.equal(report.origins[0].packageName, '@vendor/sdk')
  assert.equal(report.origins[0].label, 'User.raw')
})

test('a change to only the parameter type clears exactly the callee', async t => {
  const code = param => `
    interface Customer { name: string; metadata: Record<string, any> }
    declare function load(): Customer
    declare function save(value: ${param}): void
    const customer = load()
    save(customer)`
  const options = project(t, code('Customer'))
  const snapshot = createAnalyzer(options)
  const report = snapshot.scan()
  check(report, ['load', 'save', 'customer'])
  assert.equal(report.origins.length, 1)
  assert.deepEqual(
    report.findings.map(f => f.paths[0].segments[1]),
    ['return', 'parameter value', 'metadata'],
  )
  options.write('main.ts', code("Pick<Customer, 'name'>"))
  check(await analyzeProject(options), ['load', 'customer'])
  assert.deepEqual(snapshot.scan(), report)
})

test('an annotated string stays clear after assignment from any', async t => {
  const r = await analyzeProject(
    project(
      t,
      `
    declare const user: { id: string; meta: { raw: any } }
    const id = user.id
    const label: string = user.meta.raw
    label.toUpperCase()
    void id`,
    ),
  )
  check(r, ['user', 'user', 'meta', 'raw'])
  assert.equal(r.origins.length, 1)
  assert.equal(r.origins[0].label, 'user.meta.raw')
})

test('narrowing is per reference, while symbol coverage remembers all uses', async t => {
  const r = await analyzeProject(
    project(
      t,
      `
    type Row = { kind: 'known', value: string } | { kind: 'raw', value: any }
    declare const row: Row
    if (row.kind === 'known') void row
    else void row
    function other(row: string) { return row }`,
    ),
  )
  check(r, ['row', 'row'])
  assert.deepEqual(r.coverage.references, { clear: 3, total: 5 })
  assert.deepEqual(r.coverage.symbols, { clear: 2, total: 3 })
})

test('separate properties, parameters and returns do not share a singleton any origin', async t => {
  const r = await analyzeProject(
    project(
      t,
      `
    type Pair = { a: any; b: any }
    declare const pair: Pair
    declare const handle: (arg: any) => { result: any }
    void pair
    void handle`,
    ),
  )
  check(r, ['pair', 'handle'])
  assert.deepEqual(
    r.findings.map(f => f.paths.length),
    [2, 2],
  )
  assert.equal(r.origins.length, 4)
  assert.ok(r.origins.every(o => o.exact))
})

test('generic defaults point into a package but explicit any arguments point into user code', async t => {
  const r = await analyzeProject(
    project(
      t,
      `
    import type { Box } from '@demo/sdk'
    declare const one: Box<any>
    declare const two: Box<any>
    declare const three: Box
    void one.value
    void two
    void three`,
      {
        'node_modules/@demo/sdk/package.json': '{"name":"@demo/sdk","types":"index.d.ts"}',
        'node_modules/@demo/sdk/index.d.ts': 'export interface Box<T = any> { value: T }',
      },
    ),
  )
  check(r, ['one', 'value', 'two', 'three'])
  assert.equal(r.origins.length, 3)
  assert.deepEqual(
    r.origins.filter(o => o.file === 'main.ts').map(o => o.line),
    [3, 4],
  )
  assert.equal(r.origins.find(o => o.packageName)?.packageName, '@demo/sdk')
  assert.ok(r.origins.every(o => o.exact))
})

test('import aliases and shorthand share their declaration, shadowed names stay distinct', async t => {
  const r = await analyzeProject(
    project(
      t,
      `
    import { raw as alias } from './lib.js'
    import { raw } from './lib.js'
    void alias
    void raw
    void { alias }
    function print(raw: string) { return raw }`,
      { 'lib.ts': 'export declare const raw: any' },
    ),
  )
  check(r, ['alias', 'raw', 'alias'])
  assert.equal(r.origins.length, 1)
  assert.deepEqual(r.coverage.symbols, { clear: 1, total: 2 })
})

test('distinguishes generic payloads from unrelated built-ins and erased fields', async t => {
  const r = await analyzeProject(
    project(
      t,
      `
    interface Box<T> { hidden: T; id: string }
    type Unused<T> = { id: string }
    declare const rows: readonly string[], result: Promise<string>, data: unknown
    declare const clean: Pick<Box<any>, 'id'>, unused: Unused<any>
    declare const unsafe: Promise<ReadonlyArray<Box<any>>>
    declare const tuple: [boolean, any]
    declare const index: { [name: string]: any }
    void rows
    void result
    void data
    void clean
    void unused
    void unsafe
    void tuple
    void index
    const parsed = JSON.parse('{}')
    void parsed`,
    ),
  )
  check(r, ['unsafe', 'tuple', 'index', 'parse', 'parsed'])
  assert.deepEqual(r.findings[0].paths[0].segments, ['unsafe', 'await', '[number]', 'hidden', 'any'])
  assert.equal(r.findings.at(-1).paths[0].originId, r.findings.at(-2).paths[0].originId)
})

test('reports unresolvable symbols separately instead of coalescing them', async t => {
  const r = await analyzeProject(project(t, 'declare const raw: any; void raw.x; void raw.y'))
  check(r, ['raw', 'x', 'raw', 'y'])
  assert.equal(r.coverage.unresolvedSymbols, 2)
  assert.deepEqual(r.coverage.symbols, { clear: 0, total: 1 })
})

test('does not pass a missing dependency as either a clean or a confirmed any', async t => {
  const r = await analyzeProject(project(t, "import { bad } from 'not-installed'; void bad"))
  assert.equal(r.complete, false)
  assert.ok(r.issues.length)
  assert.deepEqual(r.findings, [])
})
