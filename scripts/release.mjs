import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const core = require('../packages/core/package.json')
const plugin = require('../packages/eslint-plugin/package.json')
assert.equal(core.name, 'hunt-any')
assert.equal(plugin.name, 'eslint-plugin-hunt-any')
assert.equal(plugin.version, core.version, 'Both packages must have the same version')
assert.equal(plugin.dependencies[core.name], core.version, 'Pin the plugin to this core release')

const tag = core.version.includes('-') ? 'beta' : 'latest'
const publish = process.argv[2] === '--publish'
assert.equal(process.argv.length, publish ? 3 : 2, 'Expected no arguments or --publish')
if (publish) {
  assert.equal(process.env.GITHUB_REPOSITORY, 'amhunt/hunt-any')
  assert.equal(process.env.GITHUB_EVENT_NAME, 'release')
  assert.equal(process.env.GITHUB_REF, 'refs/tags/v' + core.version, 'Release tag must match the packages')
}

const archives = [core, plugin].map(({ name, version }) => {
  const archive = join(import.meta.dirname, '..', 'dist', name + '-' + version + '.tgz')
  assert.ok(existsSync(archive), 'Run npm run pack:local first. Missing ' + archive)
  return archive
})

// Use the same archives and distribution tag for the rehearsal and release.
for (const archive of archives) {
  const args = [
    'publish',
    archive,
    '--access',
    'public',
    '--tag',
    tag,
    '--registry',
    'https://registry.npmjs.org/',
  ]
  args.push(publish ? '--provenance' : '--dry-run')
  if (process.env.npm_execpath) {
    execFileSync(process.execPath, [process.env.npm_execpath, ...args], { stdio: 'inherit' })
  } else {
    execFileSync('npm', args, { stdio: 'inherit' })
  }
}
