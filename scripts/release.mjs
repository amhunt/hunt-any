import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const require = createRequire(import.meta.url)
const core = require('../packages/core/package.json')
const plugin = require('../packages/eslint-plugin/package.json')
assert.equal(core.name, 'hunt-any')
assert.equal(plugin.name, 'eslint-plugin-hunt-any')
assert.equal(plugin.version, core.version, 'Both packages must have the same version')
assert.equal(plugin.dependencies[core.name], core.version, 'Pin the plugin to this core release')

const tag = core.version.includes('-') ? 'beta' : 'latest'
const publish = process.argv[2] === '--publish'
const verifyOnly = process.argv[2] === '--verify'
assert.equal(
  process.argv.length,
  publish || verifyOnly ? 3 : 2,
  'Expected no arguments, --verify or --publish',
)
if (publish) {
  assert.equal(process.env.GITHUB_REPOSITORY, 'amhunt/hunt-any')
  assert.equal(process.env.GITHUB_EVENT_NAME, 'release')
  assert.equal(process.env.GITHUB_REF, 'refs/tags/v' + core.version, 'Release tag must match the packages')
}

const archives = [core, plugin].map(({ name, version }) => {
  const archive = join(import.meta.dirname, '..', 'dist', name + '-' + version + '.tgz')
  assert.ok(existsSync(archive), 'Run npm run pack:local first. Missing ' + archive)
  return { name, version, archive }
})

function integrity(bytes) {
  return 'sha512-' + createHash('sha512').update(bytes).digest('base64')
}

async function registryRead(url, format) {
  assert.equal(url.origin, 'https://registry.npmjs.org')
  try {
    const response = await fetch(url, {
      headers: { 'cache-control': 'no-cache' },
      signal: AbortSignal.timeout(15_000),
    })
    if (response.ok) return await response[format]()
    if (response.status === 404 || response.status === 429 || response.status >= 500) return
    throw new Error('Registry returned HTTP ' + response.status + ' for ' + url)
  } catch (error) {
    if (error.name !== 'TimeoutError' && !(error instanceof TypeError && error.cause)) throw error
    console.warn('Registry request failed for ' + url + ' (' + error.message + ')')
  }
}

// npm can accept an upload minutes before the registry serves the version.
// The plugin depends on this exact core version, so wait between publishes.
async function verifyRelease({ name, version, archive }) {
  const expected = integrity(readFileSync(archive))
  const deadline = Date.now() + 20 * 60_000
  const spec = name + '@' + version
  console.log('Checking ' + spec + ' on npm under ' + tag)
  do {
    const info = await registryRead(new URL(name, 'https://registry.npmjs.org/'), 'json')
    const dist = info?.versions?.[version]?.dist
    if (dist && info['dist-tags']?.[tag] === version) {
      assert.equal(dist.integrity, expected, 'Unexpected registry integrity for ' + spec)
      const body = await registryRead(new URL(dist.tarball), 'arrayBuffer')
      if (body) {
        assert.equal(integrity(new Uint8Array(body)), expected, 'Downloaded archive mismatch for ' + spec)
        console.log('Verified ' + spec)
        return
      }
    }
    if (verifyOnly) break
    await delay(15_000)
  } while (Date.now() < deadline)
  throw new Error(spec + ' is not available under ' + tag + ' yet. Check npm before retrying publication.')
}

// Use the same archives and distribution tag for the rehearsal and release.
for (const item of archives) {
  if (verifyOnly) {
    await verifyRelease(item)
    continue
  }
  const args = [
    'publish',
    item.archive,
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
  if (publish) await verifyRelease(item)
}
