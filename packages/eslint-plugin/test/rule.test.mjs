import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Linter } from 'eslint'
import ts from 'typescript'
import { analyzeFile } from 'hunt-any'
import plugin from '../dist/index.js'

const config = plugin.configs.recommended
const ruleId = 'hunt-any/no-unsafe-reference'

function fixture(t, code, filename = 'app.ts') {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'hunt-any-eslint-')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const file = join(cwd, filename)
  const project = join(cwd, 'tsconfig.json')
  const settings = {
    compilerOptions: {
      strict: true,
      module: 'nodenext',
      jsx: 'preserve',
      types: [],
      lib: ['es5'],
    },
    files: [filename],
  }
  writeFileSync(project, JSON.stringify(settings))
  writeFileSync(file, code)
  const linter = new Linter({ cwd })
  return {
    cwd,
    file,
    program() {
      const parsed = ts.parseJsonConfigFileContent(settings, ts.sys, cwd, {}, project)
      return ts.createProgram(parsed.fileNames, parsed.options)
    },
    lint(options = { projectService: true }, ruleOptions = {}) {
      return linter.verify(
        code,
        [
          {
            ...config,
            rules: { [ruleId]: ['warn', ruleOptions] },
            languageOptions: {
              ...config.languageOptions,
              parserOptions: { tsconfigRootDir: cwd, ...options },
            },
          },
        ],
        { filename: file },
      )
    },
  }
}

test('a fresh program sees an SDK update, repeated references and a revert', t => {
  const project = fixture(
    t,
    `import type { Customer as User } from "some-sdk"
export function diff(current: User, previous: User) {
  return current.name === previous.name ? null : current.name
}`,
  )
  const sdk = join(project.cwd, 'node_modules', 'some-sdk')
  mkdirSync(sdk, { recursive: true })
  writeFileSync(
    join(sdk, 'package.json'),
    JSON.stringify({
      name: 'some-sdk',
      version: '1.0.0',
      types: 'index.d.ts',
    }),
  )
  function snapshot(value) {
    writeFileSync(
      join(sdk, 'index.d.ts'),
      `export interface Customer { name: string; metadata: Record<string, ${value}> }`,
    )
    return project.program()
  }

  // Leave the clean declaration on disk. The rule must use the parser's snapshot.
  const clean = snapshot('unknown')
  const changed = snapshot('any')
  const reverted = snapshot('unknown')
  assert.deepEqual(project.lint({ programs: [clean] }), [])
  const messages = project.lint({ programs: [changed] })
  const file = changed.getSourceFile(project.file)
  const { findings } = analyzeFile(changed, file)
  assert.deepEqual(
    findings.map(f => f.name),
    ['current', 'previous', 'current'],
  )
  assert.deepEqual(
    messages.map(m => [m.line, m.column, m.endLine, m.endColumn]),
    findings.map(f => [f.line, f.column, f.line, f.column + f.name.length]),
  )
  for (const [i, message] of messages.entries()) {
    assert.equal(message.ruleId, ruleId)
    assert.equal(message.severity, 1)
    assert.equal(message.fix, undefined)
    assert.ok(message.message.includes(findings[i].paths[0].segments.join(' → ')))
    assert.match(message.message, /some-sdk/)
  }
  assert.deepEqual(project.lint({ programs: [reverted] }), [])
})

test('respects shadowing and narrowing, grouping multiple origins per token', t => {
  const project = fixture(
    t,
    `declare const item: { ok: true; id: string } | { ok: false; a: any; b: any }
if (item.ok) {
  void item.id
} else {
  void item
}
function show(item: string) { return item }`,
  )
  const messages = project.lint({ programs: [project.program()] })
  assert.deepEqual(
    messages.map(m => [m.messageId, m.line, m.column]),
    [
      ['unsafeReference', 2, 5],
      ['unsafeReference', 5, 8],
    ],
  )
  for (const { message } of messages) {
    assert.match(message, /a → any/)
    assert.match(message, /b → any/)
  }
})

test('long diagnostics summarize extra origins while preserving every affected use', t => {
  const project = fixture(
    t,
    `declare const sdk: { a: any; b: any; c: any; d: any; e: any }
void sdk
void sdk`,
  )
  const program = project.program()
  const messages = project.lint({ programs: [program] })
  assert.equal(messages.length, 2)
  for (const { message } of messages) {
    assert.equal(message.match(/→ any/g).length, 3)
    assert.match(message, /\+2 more origins/)
  }
  const { findings } = analyzeFile(program, program.getSourceFile(project.file))
  assert.deepEqual(
    findings.map(f => f.paths.length),
    [5, 5],
  )
})

test('the recommended config highlights exact UTF-16 spans in multiline TSX', t => {
  const code = [
    'declare namespace JSX { interface Element {} }',
    'declare function Panel(props: { data: any }): JSX.Element',
    'declare const payload: any',
    'const view = (',
    '  <Panel',
    '    data={/* 🌿 */payload}',
    '  />',
    ')',
  ].join('\r\n')
  const messages = fixture(t, code, 'app.tsx').lint()
  const lines = code.split('\r\n')
  assert.deepEqual(
    messages.map(m => [m.ruleId, m.line, m.endLine, lines[m.line - 1].slice(m.column - 1, m.endColumn - 1)]),
    [
      [ruleId, 5, 5, 'Panel'],
      [ruleId, 6, 6, 'payload'],
    ],
  )
})

test('requires typed parser services instead of silently skipping the file', t => {
  const project = fixture(t, 'declare const raw: any\nvoid raw')
  assert.throws(() => project.lint({ projectService: false }), /requires type information/)
})

test('test diagnostics and incidental paths are separate opt-ins on the same program', t => {
  const project = fixture(
    t,
    `declare const item: { run(): any }
declare const raw: any
void item
void raw`,
    'app.spec.ts',
  )
  const services = { programs: [project.program()] }
  assert.deepEqual(project.lint(services), [])
  assert.deepEqual(project.lint(services, { mode: 'exhaustive' }), [])
  const both = project.lint(services, { mode: 'exhaustive', includeTests: true })
  assert.deepEqual(
    both.map(m => m.line),
    [3, 4],
  )
  assert.match(both[0].message, /incidental/)
  const direct = project.lint(services, { includeTests: true })
  assert.deepEqual(
    direct.map(m => m.line),
    [4],
  )
  assert.match(direct[0].message, /direct/)
  assert.deepEqual(project.lint(services), [])
})

test('distinguishes an unresolved import from a confirmed any', t => {
  const project = fixture(
    t,
    `import { missing } from "missing-sdk"
declare const raw: any
void missing
void raw`,
    'app.mts',
  )
  const messages = project.lint({ programs: [project.program()] })
  assert.deepEqual(
    messages.map(m => [m.messageId, m.line]),
    [
      ['incomplete', 3],
      ['unsafeReference', 4],
    ],
  )
})

test('project exceptions match the CLI by default and preserve exact direct bracket reads', t => {
  const p = fixture(
    t,
    `import type { User } from "sdk"
declare const user: User
void user.name
void user['data']`,
  )
  const sdk = join(p.cwd, 'node_modules', 'sdk')
  mkdirSync(sdk, { recursive: true })
  writeFileSync(join(sdk, 'index.d.ts'), 'export interface User { name: string; data: any }')
  const rule = { package: 'sdk', member: 'User.data', reason: 'Data adapter' }
  writeFileSync(join(p.cwd, 'hunt-any.config.json'), JSON.stringify({ ignoreOrigins: [rule] }))
  const services = { programs: [p.program()] }
  const lint = p.lint(services)
  assert.deepEqual(
    lint.map(m => [m.line, m.column, m.endColumn]),
    [[4, 11, 17]],
  )
  assert.equal(p.lint(services, { ignoreOrigins: [] }).length, 3)
  assert.equal(p.lint(services, { ignoreOrigins: [rule] }).length, 1)
})
