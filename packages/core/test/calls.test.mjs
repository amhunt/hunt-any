import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import ts from 'typescript'
import { analyzeFile } from '../dist/index.js'

function scan(lines, extension = 'ts') {
  const file = resolve('calls-fixture.' + extension)
  const options = {
    strict: true,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.Preserve,
    types: [],
    lib: ['lib.es2022.d.ts'],
    skipLibCheck: true,
  }
  const host = ts.createCompilerHost(options)
  const read = host.readFile
  host.readFile = path => (path === file ? lines.join('\n') : read(path))
  const program = ts.createProgram([file], options, host)
  const source = program.getSourceFile(file)
  assert.deepEqual(
    ts.getPreEmitDiagnostics(program, source).map(d => d.messageText),
    [],
  )
  const result = analyzeFile(program, source)
  assert.deepEqual(result.issues, [])
  return result
}

function analyze(lines, extension) {
  const result = scan(lines, extension)
  return name =>
    result.findings
      .filter(f => f.name === name)
      .map(f => [f.line, f.paths.map(p => p.segments.slice(1).join(' → ')).sort()])
}

test('calls use only the chosen overload while a function passed as a value keeps all overloads', () => {
  const findings = analyze([
    "declare function read(key: 'name'): string",
    'declare function read(key: string): any',
    'declare function register(fn: unknown): void',
    "read('name')",
    'register(read)',
    "read('other');",
    "(read)('name')",
  ])
  assert.deepEqual(findings('read'), [
    [5, ['return → any']],
    [6, ['return → any']],
  ])
})

test('optional member calls and parenthesized calls select the final identifier only', () => {
  const findings = analyze([
    "declare const api: { get(key: 'name'): string; get(key: string): any } | undefined",
    "api?.get?.('name');",
    "(api!.get)('name');",
    "api!.get('other')",
  ])
  assert.deepEqual(findings('get'), [[4, ['return → any']]])
})

test('dot, bracket, optional and destructured calls select the same overload', () => {
  const findings = analyze([
    "declare const api: { get(key: 'name'): string; get(key: string): any }",
    "api.get('name')",
    "api.get('other')",
    "api['get']('name')",
    "api['get']('other')",
    "api?.['get']?.('name')",
    "api?.[`get`]?.('other')",
    'const { get: read } = api',
    "read('name')",
    "read('other')",
    "api[('get' as const)]('other')",
    "void api['get']",
  ])
  assert.deepEqual(
    findings('get'),
    [3, 5, 7, 11, 12].map(line => [line, ['return → any']]),
  )
  assert.deepEqual(findings('read'), [[10, ['return → any']]])
})

test('bracket access checks the property type, including chained receivers and writes', () => {
  const findings = analyze([
    'declare const api: { read(): any; meta: { raw: any }; ok: string }',
    "void api['read']()",
    "void api['meta']['raw']",
    "api['meta']['raw'] = 42",
    "void api['ok']",
  ])
  assert.deepEqual(findings('read'), [[2, ['return → any']]])
  assert.deepEqual(findings('meta'), [
    [3, ['raw → any']],
    [4, ['raw → any']],
  ])
  assert.deepEqual(findings('raw'), [
    [3, ['any']],
    [4, ['any']],
  ])
  assert.deepEqual(findings('ok'), [])
})

test('literal and dot member references share a symbol and the same exact origin', () => {
  const result = scan([
    'declare const api: { read(): any } | undefined',
    'api?.read()',
    "api?.['read']()",
    "api?.[('read' as const)]()",
  ])
  const uses = result.findings.filter(f => f.name === 'read')
  assert.equal(uses.length, 3)
  assert.ok(uses[0].symbolId)
  assert.equal(new Set(uses.map(f => f.symbolId)).size, 1)
  assert.equal(result.origins.length, 1)
  assert.equal(result.origins[0].exact, true)
  assert.equal(result.origins[0].line, 1)
})

test('JSX uses the selected signature for opening, self-closing and qualified component tags', () => {
  const findings = analyze(
    [
      'declare namespace JSX { interface Element {} }',
      'declare function Show(p: { kind: "safe"; id: string }): JSX.Element',
      'declare function Show(p: { kind: "unsafe"; extra: any }): JSX.Element',
      'declare const UI: { Show: typeof Show }',
      'const a = <Show kind="safe" id="ok" />',
      'const b = <Show kind="unsafe" extra={2}></Show>',
      'const c = <UI.Show kind="safe" id="ok"></UI.Show>',
      'const d = <UI.Show kind="unsafe" extra={3} />',
      'void Show',
    ],
    'tsx',
  )
  assert.deepEqual(
    findings('Show'),
    [6, 8, 9].map(line => [line, ['parameter p → extra → any']]),
  )
})

test('generic JSX components honor type arguments and inferred payloads', () => {
  const findings = analyze(
    [
      'declare namespace JSX { interface Element {} }',
      'declare function View<T>(props: { data: T }): JSX.Element',
      'declare const item: { raw: any }',
      'const a = <View data={1} />',
      'const b = <View data={item} />',
      'const c = <View<any> data={1} />',
    ],
    'tsx',
  )
  assert.deepEqual(findings('View'), [
    [5, ['parameter props → data → raw → any']],
    [6, ['parameter props → data → any']],
  ])
})

test('the chosen Object.fromEntries overload drives the result, including the untyped fallback', () => {
  const findings = analyze([
    'declare const pairs: [string, string][]',
    'declare const loose: unknown[][]',
    'Object.fromEntries(pairs)',
    'Object.fromEntries(loose)',
    'Object.fromEntries(pairs)',
    "JSON.parse('{}')",
  ])
  assert.deepEqual(findings('fromEntries'), [[4, ['return → any']]])
  assert.deepEqual(findings('parse'), [[6, ['return → any']]])
})

test('generic calls substitute parameters and results per invocation, including inferred arguments', () => {
  const findings = analyze([
    'declare function save<T>(item: T): void',
    'declare function load<T>(): T',
    'declare const payload: { raw: any }',
    "save('ok')",
    'save(payload)',
    'save<number>(1)',
    'load<{ raw: any }>();',
    '(load<string>)()',
    'load<any>()',
  ])
  assert.deepEqual(findings('save'), [[5, ['parameter item → raw → any']]])
  assert.deepEqual(findings('load'), [
    [7, ['return → raw → any']],
    [9, ['return → any']],
  ])
})

test('new uses instantiated constructors, including an implicit constructor with no declaration', () => {
  const findings = analyze([
    'type Jobs = { export: { input: string; output: number } }',
    'declare class WorkerClient<T> { request(job: T): Promise<T> }',
    'declare class Box<T> { value: T }',
    'declare class Writer<T> { constructor(item: T) }',
    'new WorkerClient<Jobs>()',
    'new Box<string>()',
    'new Box<any>()',
    "new Writer<string>('ok')",
    "new Writer<any>('raw')",
  ])
  assert.deepEqual(findings('WorkerClient'), [])
  assert.deepEqual(findings('Box'), [[7, ['return → value → any']]])
  assert.deepEqual(findings('Writer'), [[9, ['parameter item → any']]])
})

test('untyped callees retain direct any paths even when TypeScript synthesizes a call signature', () => {
  const findings = analyze([
    'declare const opaque: any',
    'opaque()',
    'new opaque();',
    '(opaque as () => string)()',
  ])
  assert.deepEqual(findings('opaque'), [
    [2, ['any']],
    [3, ['any']],
    [4, ['any']],
  ])
})
