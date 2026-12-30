import assert from 'node:assert/strict'
import test from 'node:test'
import ts from 'typescript'
import { collectReferences } from '../dist/compiler/references.js'

function check(code, expected, fileName = 'example.ts') {
  const file = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true)
  assert.deepEqual(
    file.parseDiagnostics.map(diagnostic => diagnostic.messageText),
    [],
  )
  const references = collectReferences(file)
  assert.deepEqual(
    references.map(id => id.text),
    expected,
  )
  return references
}

test('keeps distinct receiver and member spans in lexical order', () => {
  const code = `
    import type { Customer } from "some-sdk"
    export function diff(current: Customer, previous: Customer) {
      return current.name === previous.name ? null : current.name
    }
  `
  const references = check(code, ['current', 'name', 'previous', 'name', 'current', 'name'])
  const start = code.indexOf('return')
  const tokens = [...code.matchAll(/current|previous|name/g)].filter(token => token.index > start)
  assert.deepEqual(
    references.map(id => [id.getStart(), id.end]),
    tokens.map(token => [token.index, token.index + token[0].length]),
  )
})

test('distinguishes module specifiers and type expressions from value expressions', () => {
  check(
    `
    import { type A, value as local } from "pkg"
    import * as ns from "pkg"
    import Alias = ns.Nested
    export { local as publicValue, type A }
    export * as more from "pkg"
    type Query = typeof ns.value
    interface Shape extends ns.Base<A> { [key]: typeof local }
    const factory = make<ns.Result>
    const result = factory(local as A) satisfies Shape
    export default typeof result === "string" ? result : <A>fallback
  `,
    ['make', 'factory', 'local', 'result', 'result', 'fallback'],
  )
})

test('distinguishes binding and object keys from defaults, shorthand, spread and computed keys', () => {
  check(
    `
    const { name, source: alias, [key]: other = fallback, ...rest } = customer
    const [first = initial] = items
    const view = { name, alias: other, [lookup.id]: first, ...rest }
  `,
    ['key', 'fallback', 'customer', 'initial', 'items', 'name', 'other', 'lookup', 'id', 'first', 'rest'],
  )
})

test('keeps writes and loop expressions while dropping labels', () => {
  check(
    `
    outer: for (const item of items) {
      if (item.done) continue outer
      holder.current ??= item
      count++
      if (stop) break outer
    }
  `,
    ['items', 'item', 'done', 'holder', 'current', 'item', 'count', 'stop'],
  )
})

test('keeps destructuring assignment targets even when matching bindings would be skipped', () => {
  check(`({ a: target, b = fallback, [key]: dest.field } = record)`, [
    'target',
    'b',
    'fallback',
    'key',
    'dest',
    'field',
    'record',
  ])
  check('[first, second] = list', ['first', 'second', 'list'])
})

test('keeps runtime class heritage, decorators, computed members and accessor bodies', () => {
  check(
    `
    @decorate(config)
    abstract class Example<T extends Bound> extends bases.Model<T> implements Contract<T> {
      abstract [typeKey]: T
      @field prop = initial;
      [method](arg: T = defaultArg) { return arg }
      get data() { return this.prop }
    }
  `,
    ['decorate', 'config', 'bases', 'Model', 'field', 'initial', 'method', 'defaultArg', 'arg', 'prop'],
  )
})

test('distinguishes declaration names from enum initializers and catch block uses', () => {
  check('enum Status { Ready = offset, Done = Ready + 1 }', ['offset', 'Ready'])
  check('try { run() } catch (err) { handle(err) }', ['run', 'handle', 'err'])
})

test('includes optional access, callees, arguments and dynamic keys', () => {
  check(
    `
    const instance = new Factory<T>(options)
    instance?.send?.(payload[index], import.meta.url, payload["label"])
    function wrap() { return new.target }
  `,
    ['Factory', 'options', 'instance', 'send', 'payload', 'index', 'url', 'payload', 'label'],
  )
})

test('counts static bracket members once and preserves the source token including quotes', () => {
  const code = [
    'const dict = { "literal": "ignore" }',
    'dict["name"] = value',
    "void dict?.[('id' as const)]",
    'void dict[`key`]',
    'void dict[index]',
    'void dict["a" + suffix]',
    'void dict[0]',
    'type Slot = typeof dict["literal"]',
  ].join('\n')
  const refs = check(code, [
    'dict',
    'name',
    'value',
    'dict',
    'id',
    'dict',
    'key',
    'dict',
    'index',
    'dict',
    'suffix',
    'dict',
  ])
  assert.deepEqual(
    refs.filter(ts.isStringLiteralLike).map(n => code.slice(n.getStart(), n.end)),
    ['"name"', "'id'", '`key`'],
  )
})

test('counts opening components and JSX values once, excluding intrinsic tags and attribute names', () => {
  check(
    `
    const tree = <Panel<Model> title={customer.name} {...props}>
      <div><UI.Button onClick={handle} /></div>
      <widgets.Row>{item}</widgets.Row>
      <custom-element data-id={id} /><svg:path />
    </Panel>
  `,
    ['Panel', 'customer', 'name', 'props', 'UI', 'Button', 'handle', 'widgets', 'Row', 'item', 'id'],
    'example.tsx',
  )
})

test('ignores ambient declarations and declaration files', () => {
  check('declare class API extends Base { [key](): void }\nvoid API', ['API'])
  check('export class API extends Base { [key](): void }', [], 'example.d.ts')
})

test('drops missing property tokens in an incomplete editor buffer', () => {
  const file = ts.createSourceFile('incomplete.ts', 'customer.', ts.ScriptTarget.Latest)
  assert.deepEqual(
    collectReferences(file).map(id => id.text),
    ['customer'],
  )
})
