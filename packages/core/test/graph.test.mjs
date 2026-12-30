import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import ts from 'typescript'
import { TypeGraph } from '../dist/analysis/graph.js'

// Keep the program and library types real, but supply the test file in memory.
function fixture(code) {
  const file = resolve('graph-fixture.ts')
  const options = {
    strict: true,
    target: ts.ScriptTarget.ES2022,
    types: [],
    lib: ['lib.es2022.d.ts'],
    skipLibCheck: true,
  }
  const host = ts.createCompilerHost(options)
  const read = host.readFile
  host.readFile = path => (path === file ? code : read(path))
  const program = ts.createProgram([file], options, host)
  const source = program.getSourceFile(file)
  const checker = program.getTypeChecker()
  assert.deepEqual(program.getSyntacticDiagnostics(source), [])
  const types = {}
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const decl of statement.declarationList.declarations) {
      types[decl.name.text] = checker.getTypeAtLocation(decl.name)
    }
  }
  return { types, program }
}

function labels(graph, type) {
  return graph
    .paths(type)
    .map(({ steps, reason }) => {
      assert.equal(reason, undefined)
      return steps
        .map(edge => edge.label)
        .filter(Boolean)
        .join('.')
    })
    .sort()
}

test('mutual recursion reaches a fixed point from either side and clean cycles stay clear', () => {
  const { program, types } = fixture(`
    interface A { b: B; raw: any }
    interface B { a: A }
    interface Clean { next?: Clean }
    declare const a: A, b: B, clean: Clean
  `)
  for (const first of [types.a, types.b]) {
    const graph = new TypeGraph(program)
    graph.paths(first)
    assert.deepEqual(labels(graph, types.a), ['raw'])
    assert.deepEqual(labels(graph, types.b), ['a.raw'])
    assert.deepEqual(labels(graph, types.clean), [])
    const expanded = graph.size
    assert.equal(graph.paths(first), graph.paths(first))
    assert.equal(graph.size, expanded)
  }
})

test('keeps both incoming type argument sites for a shared shape', () => {
  const { program, types } = fixture(`
    interface Box<T> { value: T }
    type Nested<T> = { inner: { box: Box<T> } }
    declare const pair: { first: Box<any>; second: Box<any> }
    declare const nested: { a: Nested<any>; b: Nested<any> }
    declare const tuple: [Promise<Box<any>>, Promise<Box<any>>]
    declare const filtered: Pick<{ name: string; payload: any }, 'name'>
    interface Unused<T> { name: string }
    declare const phantom: Unused<any>
  `)
  const graph = new TypeGraph(program)
  assert.deepEqual(labels(graph, types.pair), ['first.value', 'second.value'])
  assert.deepEqual(labels(graph, types.nested), ['a.inner.box.value', 'b.inner.box.value'])
  assert.deepEqual(labels(graph, types.tuple), ['[0].await.value', '[1].await.value'])
  assert.deepEqual(labels(graph, types.filtered), [])
  assert.deepEqual(labels(graph, types.phantom), [])
})

test('skips incidental standard methods while keeping their actual results and container payloads', () => {
  const { program, types } = fixture(`
    declare const names: string[], map: typeof names.map, parse: typeof JSON.parse
    declare const safe: Promise<unknown>, items: Iterable<string>
    declare const payload: ReadonlyMap<string, Promise<any[]>>, dict: Record<string, any>
    declare const parsed: ReturnType<typeof JSON.parse>
  `)
  const graph = new TypeGraph(program)
  for (const t of [types.names, types.map, types.safe, types.items]) assert.deepEqual(labels(graph, t), [])
  assert.deepEqual(labels(graph, types.parse), ['return'])
  assert.deepEqual(labels(graph, types.parsed), [''])
  assert.deepEqual(labels(graph, types.payload), ['value.await.[number]'])
  assert.deepEqual(labels(graph, types.dict), ['[string]'])
})

test('walks public properties, callbacks, overloads and construct signatures in both directions', () => {
  const { program, types } = fixture(`
    declare const key: unique symbol
    declare class Client {
      private secret: any
      protected state: any
      #hidden: any
      set only(value: any)
      [key]: any
      load(): Promise<any>
      save(data: any): void
    }
    interface Factory {
      (tag: string): string
      (cb: (item: any) => any): number
      new (seed: any): { result: any }
    }
    declare const client: Client, factory: Factory
  `)
  const graph = new TypeGraph(program)
  assert.deepEqual(labels(graph, types.client), ['[key]', 'load.return.await', 'save.parameter data'])
  assert.deepEqual(labels(graph, types.factory), [
    'parameter cb.parameter item',
    'parameter cb.return',
    'parameter seed',
    'return.result',
  ])
})

test('collapses fresh instances of the same open generic method without collapsing concrete instantiations', () => {
  const { program, types } = fixture(`
    interface Stream<T> { value: T; pipe<U>(): Stream<U> }
    declare const clean: Stream<string>, exposed: Stream<any>
  `)
  const graph = new TypeGraph(program)
  assert.deepEqual(labels(graph, types.clean), [])
  assert.deepEqual(labels(graph, types.exposed), ['value'])
  assert.ok(graph.size < 20)
})

test('reports incomplete analysis separately and preserves nearby confirmed exposures', () => {
  const { program, types } = fixture(`
    type Grow<T> = { next: Grow<T[]>; value: T }
    declare const growing: { raw: any; stream: Grow<string> }
    declare const unresolved: MissingType
  `)
  const graph = new TypeGraph(program)
  const trails = graph.paths(types.growing)
  assert.ok(trails.some(t => t.reason?.includes('exceeded')))
  assert.ok(trails.some(t => !t.reason && t.steps[0].label === 'raw'))
  assert.ok(graph.size < 1000)
  assert.match(graph.paths(types.unresolved)[0].reason, /resolve/)
})

test('a depth cutoff does not invalidate a later direct lookup of the same inner type', () => {
  const chain = Array.from({ length: 140 }, (_, i) => `interface L${i} { next: L${i + 1} }`).join('\n')
  const { program, types } = fixture(`
    ${chain}
    interface L140 { raw: any }
    declare const deep: L0, inner: L127
  `)
  const graph = new TypeGraph(program)
  assert.ok(graph.paths(types.deep).some(t => t.reason))
  assert.deepEqual(labels(graph, types.inner), ['next.'.repeat(13) + 'raw'])
})
