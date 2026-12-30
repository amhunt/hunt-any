import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { analyzeProject } from '../dist/index.js'
import { checkCoverage, parseBaseline } from '../dist/cli/policy.js'

async function scan(t, source, modules = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hunt-any-origin-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const project = join(root, 'tsconfig.json')
  writeFileSync(
    project,
    JSON.stringify({
      compilerOptions: { strict: true, module: 'NodeNext', types: [], lib: ['es2022'] },
      files: ['main.ts'],
    }),
  )
  writeFileSync(join(root, 'main.ts'), source)
  for (const [path, text] of Object.entries(modules)) {
    const name = join(root, 'node_modules', path, 'index.d.ts')
    mkdirSync(dirname(name), { recursive: true })
    writeFileSync(name, text)
  }
  const report = await analyzeProject({ project, projectId: 'origin-test' })
  assert.deepEqual(report.issues, [])
  assert.ok(report.origins.length)
  assert.ok(report.origins.every(o => typeof o.key === 'string' && o.key.length))
  return report
}

test('origin keys survive line shifts, property reordering and a new checkout', async t => {
  const source = fields => `
    interface Customer { profile: { ${fields} } }
    declare const user: Customer
    void user`
  const a = await scan(t, source('raw: any; name: string'))
  const b = await scan(t, '// comment\n\n' + source('name: string; raw: any; billing: any'))
  const raw = b.origins.find(o => o.label === 'Customer.profile.raw')
  assert.notEqual(a.origins[0].id, raw.id)
  assert.equal(a.origins[0].key, raw.key)
  assert.equal(new Set(b.origins.map(o => o.key)).size, 2)
})

test('type argument slots, tuple slots and overloads are separate origins', async t => {
  const overload = kind => `declare function get(kind: "${kind}"): any`
  const code = (a, b) => `
    declare const pair: [Map<any, any>, any, any]
    void pair
    ${overload(a)}
    ${overload(b)}
    get("a")
    get("b")`
  const original = await scan(t, code('a', 'b'))
  const reordered = await scan(t, code('b', 'a'))
  assert.equal(new Set(original.origins.map(o => o.key)).size, 6)
  const keyAtCall = r =>
    r.findings.filter(f => f.name === 'get').map(f => r.origins.find(o => o.id === f.paths[0].originId).key)
  assert.deepEqual(keyAtCall(original), keyAtCall(reordered))
})

test('adding a second any to an inline parameter keeps the existing member key', async t => {
  const code = fields => `declare function save(value: { ${fields} }): void; void save`
  const first = await scan(t, code('metadata: any'))
  const next = await scan(t, code('metadata: any; billing: any'))
  assert.equal(next.origins.length, 2)
  assert.equal(first.origins[0].key, next.origins[0].key)
})

test('indexes identify the SDK value slot across nested installations', async t => {
  const source = `
    import type { Material } from 'bridge'
    declare const material: Material
    void material.userData.wireSkin
    void material.userData.wireSolid`
  const modules = (prefix, pkg) => ({
    bridge: `export type { Material } from "${pkg}"`,
    [prefix + pkg]: 'export interface Material { userData: Record<string, any> }',
  })
  const original = await scan(t, source, modules('', '@demo/sdk'))
  const nested = await scan(t, source, modules('bridge/node_modules/', '@demo/sdk'))
  const different = await scan(t, source, modules('', '@other/sdk'))
  assert.equal(original.origins.length, 1)
  assert.equal(original.origins[0].exact, true)
  assert.equal(original.origins[0].label, 'Material.userData')
  assert.equal(original.origins[0].packageName, '@demo/sdk')
  assert.equal(original.origins[0].key, nested.origins[0].key)
  assert.notEqual(original.origins[0].key, different.origins[0].key)
  assert.deepEqual(
    original.findings.map(f => f.name),
    ['material', 'userData', 'wireSkin', 'material', 'userData', 'wireSolid'],
  )
})

test('explicit generic calls and constructors identify the actual type argument', async t => {
  const r = await scan(
    t,
    `
    declare function make<T>(): T
    declare class Box<T> { value: T }
    declare class Crate<T> { constructor(); value: T }
    const output = make<any>()
    const box = new Box<any>()
    const crate = new Crate<any>()
    void output
    void box.value
    void crate.value`,
  )
  assert.deepEqual(
    r.origins.map(o => o.line),
    [5, 6, 7],
  )
  assert.ok(r.origins.every(o => o.exact))
  assert.equal(new Set(r.origins.map(o => o.key)).size, 3)
  assert.deepEqual(
    r.findings.map(f => f.name),
    ['make', 'Box', 'Crate', 'output', 'box', 'value', 'crate', 'value'],
  )
})

test('approximate member origins retain identity after a line moves', async t => {
  const source = 'declare const raw: any; void raw.first; void raw.second'
  const a = await scan(t, source)
  const b = await scan(t, '\n\n' + source)
  const keys = r => r.origins.filter(o => !o.exact).map(o => o.key)
  assert.equal(new Set(keys(a)).size, 2)
  assert.deepEqual(keys(a), keys(b))
})

function newOriginFailures(before, after) {
  const baseline = parseBaseline(before, after)
  return checkCoverage(after.coverage, { origins: { preventNew: true } }, baseline)
}

test('a discriminated union follows the unsafe variant, even if its slot and total do not change', async t => {
  const run = variants =>
    scan(
      t,
      `type EventRow = ${variants}
    declare const row: EventRow
    void row.value
    void row['value']`,
    )
  const original = await run("{ channel: 'in'; value: any } | { channel: 'out'; value: string }")
  const reordered = await run(`
    | { value: string; channel: "out" }
    | { value: any; /* unrelated */ channel: "in"; count: number }`)
  const moved = await run("{ channel: 'out'; value: any } | { channel: 'in'; value: string }")
  assert.deepEqual(original.coverage, moved.coverage)
  assert.deepEqual(
    original.findings.map(f => f.name),
    ['row', 'value', 'row', 'value'],
  )
  assert.equal(original.origins.length, 1)
  assert.equal(moved.origins.length, 1)
  assert.deepEqual(newOriginFailures(original, reordered), [])
  assert.equal(newOriginFailures(original, moved).length, 1)
})

test('reordering a union and intersection inside a signature preserves its nested tuple origins', async t => {
  const run = variants =>
    scan(
      t,
      `
    declare function submit(item: ${variants}): void
    void submit`,
    )
  const fields = '{ payload: [any, any] }'
  const original = await run(`({ ok: true } & ${fields}) | { ok: false }`)
  const reordered = await run(`{ ok: false } | (${fields} & { ok: true })`)
  const moved = await run(`({ ok: false } & ${fields}) | { ok: true }`)
  assert.equal(new Set(original.origins.map(o => o.key)).size, 2)
  assert.deepEqual(newOriginFailures(original, reordered), [])
  assert.equal(parseBaseline(original, moved).newOrigins.length, 2)
})

test('generic union arguments track the tagged branch in the dependency declaration', async t => {
  const run = variants =>
    scan(
      t,
      `
    import type { EventRow } from 'sdk'
    declare const row: EventRow
    void row.data`,
      {
        sdk: `
      interface Entry<K, V> { code: K; data: V }
      export type EventRow = ${variants}`,
      },
    )
  const original = await run('Entry<1, any> | Entry<2, string>')
  const reordered = await run('Entry<2, string> | Entry<1, any>')
  const moved = await run('Entry<2, any> | Entry<1, string>')
  assert.equal(original.origins.length, 1)
  assert.equal(original.origins[0].exact, true)
  assert.equal(original.origins[0].packageName, 'sdk')
  assert.deepEqual(newOriginFailures(original, reordered), [])
  assert.equal(newOriginFailures(original, moved).length, 1)
})
