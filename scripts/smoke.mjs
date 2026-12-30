import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// All consumers run outside the workspace. Only npm's package cache is shared.
const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..')
const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'hunt-any-pack-')))
const write = (file, value) =>
  writeFileSync(join(cwd, file), typeof value === 'string' ? value : JSON.stringify(value))
const pinned = name => `${name}@${require(`${name}/package.json`).version}`

function run(command, args, status = 0) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' })
  if (result.error) throw result.error
  assert.equal(result.status, status, [command, ...args].join(' ') + '\n' + result.stdout + result.stderr)
  return result.stdout
}

function npm(...args) {
  // npm ci can populate the tarball cache without the registry metadata needed
  // for a new consumer. Use npm --offline run smoke to disallow any requests.
  const options = ['--prefer-offline', '--ignore-scripts', '--no-audit', '--no-fund']
  return process.env.npm_execpath
    ? run(process.execPath, [process.env.npm_execpath, ...args, ...options])
    : run('npm', [...args, ...options])
}

function pack(folder) {
  const [archive] = JSON.parse(npm('pack', '--json', join(root, 'packages', folder)))
  const files = archive.files.map(file => file.path)
  const expected = ['package.json', 'dist/index.js', 'dist/index.d.ts', 'README.md', 'LICENSE']
  if (folder === 'core') expected.push('bin/hunt-any.js', 'dist/cli/index.js')
  for (const path of expected) {
    assert.ok(files.includes(path), `${archive.name} is missing ${path}`)
  }
  assert.deepEqual(
    files.filter(path => !path.startsWith('dist/') && !expected.includes(path)),
    [],
  )
  return `./${archive.filename}`
}

const binary = join(cwd, 'node_modules/.bin/hunt-any')
const cli = (...args) => run(binary, args)

function compile(file) {
  write('client.json', {
    compilerOptions: { strict: true, module: 'nodenext', target: 'es2022', types: [] },
    files: [file],
  })
  run(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'client.json'])
}

function sdk(value) {
  // npm may prune the synthetic dependency while installing the plugin.
  mkdirSync(join(cwd, 'node_modules/some-sdk'), { recursive: true })
  write('node_modules/some-sdk/package.json', { name: 'some-sdk', version: '1.0.0', types: 'index.d.ts' })
  write(
    'node_modules/some-sdk/index.d.ts',
    `export interface Customer { name: string; metadata: Record<string, ${value}> }`,
  )
}

try {
  const expected = 'hunt-any ' + require('../packages/core/package.json').version
  assert.equal(run(join(root, 'node_modules/.bin/hunt-any'), ['--version']).trim(), expected)
  write('package.json', { private: true, type: 'module' })
  const core = pack('core')
  const plugin = pack('eslint-plugin')
  npm('install', '--save-exact', core, pinned('typescript'))
  assert.ok(!existsSync(join(cwd, 'node_modules/eslint')), 'Core should install without ESLint')
  assert.match(cli('--help'), /scan/)
  assert.equal(cli('--version').trim(), expected)

  // Compile and execute a TypeScript consumer against the published entry point.
  write(
    'client.ts',
    `import { analyzeProject } from 'hunt-any'
const report = await analyzeProject({ project: 'tsconfig.json' })
console.log(JSON.stringify(report))`,
  )
  compile('client.ts')
  write('tsconfig.json', {
    compilerOptions: { strict: true, module: 'nodenext', types: [], lib: ['es5'] },
    files: ['app.ts'],
  })
  write(
    'app.ts',
    `import type { Customer } from "some-sdk"
export function diff(current: Customer, previous: Customer) {
  return current.name === previous.name ? null : current.name
}`,
  )
  sdk('unknown')
  cli('scan', '--json', 'base.json')
  const base = JSON.parse(readFileSync(join(cwd, 'base.json'), 'utf8'))
  assert.deepEqual(base.coverage.references, { clear: 6, total: 6 })
  assert.deepEqual(base.coverage.symbols, { clear: 3, total: 3 })
  assert.deepEqual(JSON.parse(run(process.execPath, ['client.js'])), base)

  npm('install', '--save-exact', plugin, pinned('eslint'), pinned('@typescript-eslint/parser'))
  write(
    'eslint.config.mts',
    `import { defineConfig } from 'eslint/config'
import plugin from 'eslint-plugin-hunt-any'
export default defineConfig(plugin.configs.recommended)`,
  )
  compile('eslint.config.mts')
  sdk('any')
  const report = JSON.parse(cli('scan', '--json', '-'))
  assert.deepEqual(report.coverage.references, { clear: 3, total: 6 })
  assert.deepEqual(report.coverage.symbols, { clear: 1, total: 3 })
  assert.deepEqual(
    report.findings.map(f => f.name),
    ['current', 'previous', 'current'],
  )
  assert.equal(report.origins.length, 1)
  assert.equal(report.origins[0].packageName, 'some-sdk')
  assert.deepEqual(JSON.parse(run(process.execPath, ['client.js'])), report)
  const regression = run(binary, ['check', '--baseline', 'base.json', '--json', '-'], 1)
  assert.deepEqual(JSON.parse(regression), report)

  const lint = () =>
    JSON.parse(run(process.execPath, ['node_modules/eslint/bin/eslint.js', 'app.ts', '--format', 'json']))[0]
      .messages
  const messages = lint()
  assert.deepEqual(
    messages.map(m => [m.line, m.column, m.endLine, m.endColumn]),
    report.findings.map(f => [f.line, f.column, f.line, f.column + f.name.length]),
  )
  for (const [i, message] of messages.entries()) {
    assert.equal(message.ruleId, 'hunt-any/no-unsafe-reference')
    assert.match(message.message, /some-sdk/)
    assert.ok(message.message.includes(report.findings[i].paths[0].segments.join(' → ')))
  }

  sdk('unknown')
  assert.deepEqual(JSON.parse(cli('check', '--baseline', 'base.json', '--json', '-')), base)
  assert.deepEqual(lint(), [])
  console.log('Packed CLI, TypeScript API and ESLint agree across an SDK upgrade and revert.')
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
