import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { analyzeProject, createAnalyzer } from '../dist/index.js'
import { parseBaseline } from '../dist/cli/policy.js'
const cli = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url))
const rule = { package: 'sdk', member: 'User.data', reason: 'Checked by the SDK adapter' }

function fixture(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'hunt-any-exceptions-')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const project = join(cwd, 'tsconfig.json')
  const code = `import type { User } from 'sdk'
import type { User as Other } from 'other'
declare const user: User, mixed: { user: User; risk: any }, other: Other
void user.id
void user.data
void user['data']
void mixed.user
void other.id`
  writeFileSync(
    project,
    JSON.stringify({ compilerOptions: { strict: true, types: [], lib: ['es5'], module: 'nodenext' } }),
  )
  writeFileSync(join(cwd, 'app.ts'), code)
  for (const pkg of ['sdk', 'other']) {
    const path = join(cwd, 'node_modules', pkg)
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'index.d.ts'), 'export interface User { id: string; data: any }')
  }
  return { cwd, project, code }
}

test('exceptions apply per source, preserve direct reads and never clear an independent path', async t => {
  const { cwd, project, code } = fixture(t)
  const stale = { ...rule, member: 'Removed.old' }
  writeFileSync(join(cwd, 'hunt-any.config.json'), JSON.stringify({ ignoreOrigins: [rule, stale] }))
  const analyzer = createAnalyzer({ project })
  const r = analyzer.scan()
  assert.equal(r.complete, true)
  assert.deepEqual(
    r.findings.map(f => f.name),
    ['data', 'data', 'mixed', 'other'],
  )
  assert.equal(r.findings[2].paths.length, 1)
  assert.equal(r.suppressed.paths, 5)
  assert.equal(r.suppressed.references, 4)
  assert.equal(r.suppressed.rules.find(x => x.member === rule.member).matches, 5)
  assert.equal(analyzer.inspectReference({ file: 'app.ts', offset: code.indexOf('user.id') }).status, 'clear')
  const raw = await analyzeProject({ project, config: false })
  assert.equal(raw.coverage.references.total, r.coverage.references.total)
  assert.equal(raw.coverage.references.clear + 4, r.coverage.references.clear)
  assert.throws(() => parseBaseline(raw, r), /settings/)
  const other = await analyzeProject({
    project,
    ignoreOrigins: [stale, { ...rule, reason: 'Changed explanation' }],
  })
  assert.doesNotThrow(() => parseBaseline(other, r))
  const invoke = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' })
  const terminal = invoke('scan')
  assert.equal(terminal.status, 0, terminal.stderr)
  assert.match(terminal.stdout, /suppressed 5 paths and cleared 4 references/)
  assert.match(terminal.stdout, /Unused exception: sdk  Removed.old/)
  const json = JSON.parse(invoke('scan', '--json', '-').stdout)
  assert.deepEqual(json.suppressed, r.suppressed)
})

test('a typo, wildcard, duplicate or missing reason cannot silently widen exceptions', async t => {
  const { project } = fixture(t)
  for (const ignoreOrigins of [
    null,
    {},
    [null],
    [rule, rule],
    [{ ...rule, reason: ' ' }],
    [{ ...rule, package: '*' }],
    [{ ...rule, member: 'User.*' }],
    [{ ...rule, typo: true }],
  ]) {
    await assert.rejects(analyzeProject({ project, ignoreOrigins }), /ignoreOrigins|origin exception/)
  }
})
