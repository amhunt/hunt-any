import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import test from 'node:test'
import ts from 'typescript'
import { projectIdentity } from '../dist/compiler/project.js'
import { analyzeProject } from '../dist/index.js'
import { parseBaseline } from '../dist/cli/policy.js'

function workspace(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hunt-any-project-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, '.git'))
  return (name, value) => {
    const file = join(dir, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
    return file
  }
}

const options = { strict: true, types: [], lib: ['es5'] }

test('nearest named package distinguishes projects using the same local config path', t => {
  const write = workspace(t)
  write('package.json', { name: 'workspace' })
  const snapshot = name => {
    write(name + '/package.json', { name: '@example/' + name })
    const file = write(name + '/tsconfig.json', {})
    return projectIdentity(file, {})
  }
  const client = snapshot('client')
  const service = snapshot('service')
  assert.notEqual(client.projectId, service.projectId)
  assert.equal(client.compilerHash, service.compilerHash)
})

test('sibling config basenames outside the working directory cannot share a baseline', async t => {
  const write = workspace(t)
  const scan = folder => {
    write(folder + '/app.ts', 'declare const raw: any; void raw')
    const project = write(folder + '/tsconfig.json', { compilerOptions: options, files: ['app.ts'] })
    return analyzeProject({ project })
  }
  const base = await scan('web')
  const head = await scan('admin')
  assert.equal(base.complete && head.complete, true)
  assert.equal(isAbsolute(base.project), false)
  assert.match(base.project, /web\/tsconfig\.json$/)
  assert.notEqual(base.projectId, head.projectId)
  assert.throws(() => parseBaseline(base, head), /projectId|project identity/i)
})

test('moved checkouts use the package name and internal config path, independent of source line shifts', async t => {
  const write = workspace(t)
  const scan = (dir, padding, strict) => {
    write(dir + '/package.json', { name: '@example/team' })
    write(dir + '/base.json', {
      compilerOptions: { ...options, strict, paths: { '@app/*': ['./app/*'] }, typeRoots: ['./types'] },
    })
    write(dir + '/app/main.ts', padding + 'declare const raw: any; void raw')
    const project = write(dir + '/app/tsconfig.json', {
      extends: '../base.json',
      compilerOptions: { rootDir: '.' },
      files: ['main.ts'],
    })
    return analyzeProject({ project })
  }
  const base = await scan('original', '', true)
  const moved = await scan('renamed', '// New heading\n\n', true)
  assert.equal(base.complete && moved.complete, true)
  assert.notEqual(base.project, moved.project)
  assert.equal(base.projectId, moved.projectId)
  assert.equal(base.compilerHash, moved.compilerHash)
  assert.deepEqual(parseBaseline(base, moved).newOrigins, [])
  const drift = await scan('renamed', '', false)
  assert.throws(() => parseBaseline(base, drift), /compilerHash|compiler options/i)
  const sibling = write('renamed/tools/tsconfig.json', {})
  assert.notEqual(projectIdentity(sibling, {}).projectId, moved.projectId)
})

test('compiler identity normalizes paths and alias keys while retaining resolution order and type settings', t => {
  const write = workspace(t)
  const config = write('tsconfig.json', {})
  const fingerprint = options => projectIdentity(config, options).compilerHash
  const original = {
    strict: true,
    module: ts.ModuleKind.ESNext,
    types: ['node'],
    rootDirs: ['./src', './other'],
    paths: { 'sdk/*': ['./sdk/*', './fallback/*'], 'utils/*': ['./utils/*'] },
  }
  const base = fingerprint(original)
  assert.equal(
    base,
    fingerprint({
      ...original,
      rootDirs: [join(dirname(config), 'src'), 'other'],
      noEmit: true,
      sourceMap: true,
      paths: { 'utils/*': ['./utils/*'], 'sdk/*': ['sdk/*', 'fallback/*'] },
    }),
  )
  for (const changes of [
    { noUncheckedIndexedAccess: true },
    { types: ['custom'] },
    { rootDirs: ['./other'] },
    { module: ts.ModuleKind.NodeNext },
    { pathsBasePath: join(dirname(config), 'base') },
    { paths: { ...original.paths, 'sdk/*': ['./fallback/*', './sdk/*'] } },
  ])
    assert.notEqual(base, fingerprint({ ...original, ...changes }))
})

test('dropping a file from tsconfig cannot improve coverage against the original baseline', async t => {
  const write = workspace(t)
  write('safe.ts', 'declare const safe: string; void safe')
  write('unsafe.ts', 'declare const raw: any; void raw')
  const scan = files =>
    analyzeProject({ project: write('tsconfig.json', { compilerOptions: options, files }) })
  const base = await scan(['safe.ts', 'unsafe.ts'])
  const head = await scan(['safe.ts'])
  assert.equal(base.complete && head.complete, true)
  assert.ok(base.coverage.references.total > head.coverage.references.total)
  assert.throws(() => parseBaseline(base, head), /compilerHash|compiler options/i)
})

test('selection follows inherited patterns and references while allowing new glob matches', t => {
  const write = workspace(t)
  write('src/a.ts', 'export const a = 1')
  write('shared.ts', 'export const shared = 2')
  write('app/local.ts', 'export const local = 3')
  write('base.json', {
    files: ['shared.ts', '${configDir}/local.ts'],
    include: ['src/**/*.ts', 'lib/**/*.ts'],
    exclude: ['src/generated'],
  })
  const parse = (overrides = {}) => {
    const config = write('app/tsconfig.json', {
      extends: '../base.json',
      references: [{ path: '../lib' }, { path: '../other' }],
      ...overrides,
    })
    const parsed = ts.getParsedCommandLineOfConfigFile(
      config,
      {},
      { ...ts.sys, onUnRecoverableConfigFileDiagnostic: assert.fail },
    )
    assert.deepEqual(parsed.errors, [])
    return { ...projectIdentity(config, parsed.options, undefined, parsed), count: parsed.fileNames.length }
  }
  const base = parse()
  assert.deepEqual(
    base,
    parse({
      files: ['./local.ts', '../shared.ts'],
      include: ['../lib/**/*.ts', '../src/**/*.ts'],
      exclude: ['./../src/generated'],
      references: [{ path: '../other/tsconfig.json' }, { path: '../lib' }],
    }),
  )
  write('src/b.ts', 'export const b = 4')
  assert.deepEqual(parse(), { ...base, count: base.count + 1 })
  for (const change of [
    { files: ['local.ts'] },
    { include: ['../src/**/*.ts'] },
    { exclude: [] },
    { references: [{ path: '../lib' }] },
  ])
    assert.notEqual(parse(change).compilerHash, base.compilerHash)
})

test('an explicit project ID can identify equivalent anonymous checkouts', async t => {
  const write = workspace(t)
  const scan = folder => {
    write(folder + '/app.ts', 'declare const data: unknown; void data')
    const project = write(folder + '/tsconfig.json', { compilerOptions: options, files: ['app.ts'] })
    return analyzeProject({ project, projectId: 'shared-service' })
  }
  const base = await scan('base')
  const head = await scan('head')
  assert.equal(base.projectId, 'shared-service')
  assert.deepEqual(parseBaseline(base, head).newOrigins, [])
  assert.throws(() => projectIdentity(write('empty.json', {}), {}, '   '), /projectId/)
})
