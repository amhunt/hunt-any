import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { analyzeProject, createAnalyzer } from '../dist/index.js'

function fixture(t, code, files = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hunt-any-modes-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const project = join(dir, 'tsconfig.json')
  writeFileSync(
    project,
    JSON.stringify({
      compilerOptions: { strict: true, types: [], lib: ['es2022'], module: 'nodenext', jsx: 'preserve' },
    }),
  )
  for (const [path, text] of Object.entries({ 'app.ts': code, ...files })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  return { project }
}

test('focus keeps unseen SDK fields and payload callbacks while isolating incidental methods', async t => {
  const project = fixture(
    t,
    `import type { Customer } from "sdk"
declare const user: Customer
void user.name
user.toJSON()
void user.raw`,
    {
      'node_modules/sdk/index.d.ts': `export interface Customer {
      name: string; raw: any; callback: (options: { value: any }) => string; toJSON(): any
    }`,
    },
  )
  const focused = await analyzeProject(project)
  const full = await analyzeProject({ ...project, mode: 'exhaustive' })
  assert.ok(focused.complete && full.complete)
  assert.equal(focused.origins.length, 3)
  assert.ok(focused.origins.every(o => o.packageName === 'sdk'))
  const names = ['user', 'user', 'toJSON', 'user', 'raw']
  assert.deepEqual(
    focused.findings.map(f => f.name),
    names,
  )
  assert.deepEqual(
    full.findings.map(f => f.name),
    names,
  )
  assert.deepEqual(
    focused.findings[0].paths.map(p => p.classification),
    ['structural', 'structural'],
  )
  assert.equal(focused.findings.at(-1).paths[0].classification, 'direct')
  const extra = full.findings[0].paths.find(p => p.classification === 'incidental')
  assert.deepEqual(extra.segments, ['user', 'toJSON', 'return', 'any'])
  assert.equal(full.findings[2].paths[0].classification, 'structural')
})

test('the same source via multiple paths prefers structural evidence', async t => {
  const project = fixture(
    t,
    `interface Payload { data: any }
declare const obj: { get(): Payload; data: { nested: { row: Payload } } }
void obj`,
  )
  const result = await analyzeProject({ ...project, mode: 'exhaustive' })
  assert.equal(result.findings[0].paths.length, 1)
  assert.equal(result.findings[0].paths[0].classification, 'structural')
})

test('classify augmented methods, global constructors and namespaces without hiding member reads', async t => {
  const project = fixture(
    t,
    `import * as api from "sdk"
declare const thing: api.Item
declare const obj: { factory: ArrayConstructor }
void thing.name
void obj
void api.clean
api.unsafe()
thing.extension()
void Object.keys({})`,
    {
      'node_modules/sdk/index.d.ts': `export interface Item { name: string }
export const clean: string
export function unsafe(): any`,
      'augment.d.ts': `import 'sdk'
declare module 'sdk' { interface Item { extension: () => any } }`,
    },
  )
  const focused = await analyzeProject(project)
  assert.deepEqual(focused.issues, [])
  assert.deepEqual(
    focused.findings.map(f => f.name),
    ['unsafe', 'extension'],
  )
  const audit = await analyzeProject({ ...project, mode: 'exhaustive' })
  for (const name of ['thing', 'obj', 'api', 'Object']) {
    const finding = audit.findings.find(f => f.name === name)
    assert.ok(
      finding?.paths.some(p => p.classification === 'incidental'),
      name,
    )
  }
})

test('test files are opt-in for scan and reference queries, not removed from type resolution', async t => {
  const files = [
    'a.test.ts',
    'stories.pw.ts',
    'more.e2e.ts',
    'landing.cy.ts',
    'b.spec.tsx',
    'c.test.mts',
    'd.spec.cts',
    '__tests__/x.ts',
    'test/y.ts',
    'tests/z.ts',
  ]
  const project = fixture(t, "import { hidden } from './a.test.js'; void hidden", {
    ...Object.fromEntries(files.map(f => [f, 'export declare const hidden: any; void hidden'])),
    'latest.ts': 'declare const demo: any; void demo',
    'testUtils/setup.ts': 'declare const setup: any; void setup',
  })
  const session = createAnalyzer(project)
  const focused = session.scan()
  assert.deepEqual(focused.issues, [])
  assert.equal(focused.settings.includeTests, false)
  assert.equal(focused.settings.mode, 'focused')
  assert.deepEqual(
    focused.findings.map(f => f.name),
    ['hidden', 'demo', 'setup'],
  )
  assert.equal(focused.coverage.references.total, 3)
  assert.ok(focused.origins.some(o => o.file === 'a.test.ts'))
  const all = createAnalyzer({ ...project, includeTests: true })
  const report = all.scan()
  assert.equal(report.findings.length, files.length + 3)
  for (const file of files) {
    const offset = report.findings.find(f => f.file === file).start
    assert.equal(session.inspectReference({ file, offset }), null)
    assert.equal(all.inspectReference({ file, offset }).status, 'affected')
  }
  assert.throws(() => createAnalyzer({ ...project, mode: 'bad' }), /mode/)
})

test('optional recursive wrappers converge and keep payloads with any visible', async t => {
  const project = fixture(
    t,
    `type Optional<T> = {
    [K in keyof T]?: T[K] extends (infer U)[] ? Optional<U>[] :
      T[K] extends object | undefined ? Optional<T[K]> : T[K]
  }
  interface Item { children: Record<string, { next: Optional<Item> }> }
  interface Loose extends Item { raw: any }
  declare const clean: Optional<Item>, exposed: Optional<Loose>
  void clean
  void exposed`,
  )
  const report = await analyzeProject(project)
  assert.deepEqual(report.issues, [])
  assert.deepEqual(
    report.findings.map(f => f.name),
    ['exposed'],
  )
  assert.deepEqual(report.findings[0].paths[0].segments, ['exposed', 'raw', 'any'])
})

test('conditional mapped types that introduce any are not treated as optional wrappers', async t => {
  const report = await analyzeProject(
    fixture(
      t,
      `type Swap<T> = {
    [K in keyof T]?: T[K] extends string ? number : any
  }
  declare const first: Swap<{ x: string }>, second: Swap<Swap<{ x: string }>>
  void first
  void second`,
    ),
  )
  assert.deepEqual(
    report.findings.map(f => f.name),
    ['second'],
  )
})
