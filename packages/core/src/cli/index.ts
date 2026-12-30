#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { configName, projectPath, readConfig } from '../config.js'
import { analyzeProject } from '../index.js'
import { checkCoverage, metrics, parseBaseline, parsePolicy, type Policy } from './policy.js'
import { displayPath, renderReport } from './terminal.js'

const { name, version } = createRequire(import.meta.url)('../../package.json') as {
  name: string
  version: string
}
const usage = `Usage:
  ${name} scan  [options]
  ${name} check [options] [--baseline base.json]

Examples:
  ${name} scan -p ./app --json base.json
  ${name} check -p ./app --baseline base.json
  ${name} scan --mode exhaustive --include-tests --json -

Options:
  -p, --project <path>   TypeScript config file or directory (default tsconfig.json)
      --project-id <id>  Stable identity for baseline comparisons
      --mode <mode>      focused (default) or exhaustive, including incidental paths
      --include-tests    Also scan test files (excluded by default)
      --json <file|->    Save the full report, or write JSON to stdout with -
      --limit <n>        Number of origins to display (default 10, 0 for summary)
      --config <file>    Analysis settings and CI policy (default ${configName})
      --baseline <file>  JSON scan of the base revision (check only)
  -v, --version          Show installed version
  -h, --help             Show this help

With only a baseline, check prevents decreases in both coverage percentages.
Exit codes: 0 success, 1 failed policy check, 2 invalid or incomplete scan.`

function readJson(path: string): unknown {
  const text = readFileSync(path, 'utf8')
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`Invalid JSON in ${path}.`)
  }
}

function loadPolicy(raw: Record<string, unknown> | undefined, path: string, baseline?: string): Policy {
  if (raw) return parsePolicy(raw)
  if (!baseline)
    throw new Error(
      `Missing policy in ${path}. Configure checks or run "${name} scan --json base.json" on the base revision, then "${name} check --baseline base.json".`,
    )
  return { references: { preventDecrease: true }, symbols: { preventDecrease: true } }
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
      project: { type: 'string', short: 'p', default: 'tsconfig.json' },
      'project-id': { type: 'string' },
      mode: { type: 'string' },
      'include-tests': { type: 'boolean' },
      config: { type: 'string' },
      baseline: { type: 'string' },
      json: { type: 'string' },
      limit: { type: 'string', default: '10' },
    },
  })
  if (values.version) {
    console.log(`${name} ${version}`)
    return 0
  }
  if (values.help || process.argv.length === 2) {
    console.log(usage)
    return 0
  }
  const [command] = positionals
  if (positionals.length !== 1 || (command !== 'scan' && command !== 'check')) {
    throw new Error(`Expected scan or check. Run ${name} --help for usage.`)
  }
  for (const [key, value] of Object.entries(values)) {
    if (value === '') throw new Error(`--${key} requires a value.`)
  }
  if (command === 'scan' && values.baseline) {
    throw new Error('--baseline is only available with check.')
  }
  const project = projectPath(values.project)
  const options = readConfig(dirname(project), values.config)
  if (command === 'scan' && options.policy) parsePolicy(options.policy)
  const mode = values.mode ?? options.analysis.mode ?? 'focused'
  if (mode !== 'focused' && mode !== 'exhaustive') {
    throw new Error('--mode must be focused or exhaustive.')
  }
  const limit = Number(values.limit)
  if (!/^\d+$/.test(values.limit) || !Number.isSafeInteger(limit)) {
    throw new Error('--limit must be a non-negative integer.')
  }
  const config = values.config ? resolve(values.config) : resolve(dirname(project), configName)
  const baselinePath = values.baseline && resolve(values.baseline)
  if (values.json && values.json !== '-' && [project, config, baselinePath].includes(resolve(values.json))) {
    throw new Error('--json must differ from the project, policy and baseline files.')
  }
  const policy = command === 'check' ? loadPolicy(options.policy, config, baselinePath) : undefined
  if (!baselinePath && policy?.origins?.preventNew) {
    throw new Error('origins.preventNew requires --baseline <report.json>.')
  }
  if (!baselinePath && metrics.some(metric => policy?.[metric]?.preventDecrease)) {
    throw new Error('preventDecrease requires --baseline <report.json>.')
  }
  const rawBase = baselinePath ? readJson(baselinePath) : undefined
  const report = await analyzeProject({
    project,
    mode,
    config: false,
    projectId: values['project-id'] ?? options.projectId,
    includeTests: values['include-tests'] ?? options.analysis.includeTests,
    ignoreOrigins: options.analysis.ignoreOrigins,
  })
  const base = baselinePath ? parseBaseline(rawBase, report) : undefined
  if (values.json) {
    const json = JSON.stringify(report, null, 2) + '\n'
    if (values.json === '-') process.stdout.write(json)
    else writeFileSync(values.json, json)
  }
  if (values.json !== '-') console.log(renderReport(report, limit, policy, base))
  if (!report.complete) {
    console.error('Analysis incomplete. Coverage cannot be verified.')
    return 2
  }
  if (policy) {
    const failures = checkCoverage(report.coverage, policy, base, displayPath(report.project))
    for (const failure of failures) console.error(`FAIL  ${failure}`)
    if (failures.length) return 1
    if (values.json !== '-') console.log('PASS  All enabled checks passed.')
  }
  return 0
}

main()
  .then(code => {
    process.exitCode = code
  })
  .catch((error: unknown) => {
    console.error(`${name}: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 2
  })
