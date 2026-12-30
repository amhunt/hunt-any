import { isDeepStrictEqual } from 'node:util'
import type { Origin, ProjectReport } from '../index.js'

export const metrics = ['references', 'symbols'] as const
type Metric = (typeof metrics)[number]
type Counts = ProjectReport['coverage']['references']
export type Baseline = Record<Metric, Counts> & {
  originCount: number
  newOrigins: Origin[]
  impact: Map<string, { previouslyClear: number; unmatched: number }>
}
export type Policy = Partial<Record<Metric, { minimum?: number; preventDecrease?: boolean }>> & {
  origins?: { preventNew?: boolean }
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Expected an object for ${field}.`)
  }
  return value as Record<string, unknown>
}

function allowKeys(value: Record<string, unknown>, keys: readonly string[], field: string) {
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error(`Unknown setting ${field}.${key}.`)
  }
}

export function parsePolicy(input: unknown): Policy {
  const object = record(input, 'config')
  allowKeys(object, [...metrics, 'origins'], 'config')
  const policy: Policy = {}
  let enabled = false
  for (const metric of metrics) {
    if (!Object.hasOwn(object, metric)) continue
    const rule = record(object[metric], metric)
    allowKeys(rule, ['minimum', 'preventDecrease'], metric)
    const { minimum, preventDecrease } = rule
    if (
      minimum !== undefined &&
      (typeof minimum !== 'number' || !Number.isFinite(minimum) || minimum < 0 || minimum > 100)
    ) {
      throw new Error(`${metric}.minimum must be a percentage from 0 to 100.`)
    }
    if (preventDecrease !== undefined && typeof preventDecrease !== 'boolean') {
      throw new Error(`${metric}.preventDecrease must be a boolean.`)
    }
    enabled ||= minimum !== undefined || preventDecrease === true
    policy[metric] = {
      ...(minimum !== undefined && { minimum }),
      ...(preventDecrease !== undefined && { preventDecrease }),
    }
  }
  if (Object.hasOwn(object, 'origins')) {
    const rule = record(object.origins, 'origins')
    allowKeys(rule, ['preventNew'], 'origins')
    if (rule.preventNew !== undefined && typeof rule.preventNew !== 'boolean') {
      throw new Error('origins.preventNew must be a boolean.')
    }
    enabled ||= rule.preventNew === true
    policy.origins = rule.preventNew === undefined ? {} : { preventNew: rule.preventNew }
  }
  if (!enabled) throw new Error('Enable at least one minimum, preventDecrease or preventNew check.')
  return policy
}

function counts(value: unknown, metric: Metric): Counts {
  const { clear, total } = record(value, `baseline.coverage.${metric}`)
  if (
    typeof clear !== 'number' ||
    !Number.isSafeInteger(clear) ||
    clear < 0 ||
    typeof total !== 'number' ||
    !Number.isSafeInteger(total) ||
    total < clear
  ) {
    throw new Error(`Invalid baseline counts for ${metric}.`)
  }
  return { clear, total }
}

// Locations and IDs can move between revisions. Consume one occurrence per key
// so an additional, indistinguishable source cannot hide behind an existing one.
function addedOrigins(raw: unknown[], current: Origin[]): Origin[] {
  const remaining = new Map<string, number>()
  const ids = new Set<string>()
  for (const item of raw) {
    const { id, key } = record(item, 'baseline.origins[]')
    if (typeof id !== 'string' || !id || ids.has(id) || typeof key !== 'string' || !key) {
      throw new Error('Invalid baseline origin. Regenerate it with a full scan.')
    }
    ids.add(id)
    remaining.set(key, (remaining.get(key) ?? 0) + 1)
  }
  return current.filter(({ key }) => {
    const count = remaining.get(key) ?? 0
    if (count === 0) return true
    remaining.set(key, count - 1)
    return false
  })
}

// Only compare reference positions in identical source files. A changed
// dependency can affect a reference without moving that reference at all.
function compareUses(
  base: Record<string, unknown>,
  current: ProjectReport,
  added: Origin[],
): Baseline['impact'] {
  const result: Baseline['impact'] = new Map()
  if (!added.length || !current.complete) return result
  const hashes = record(base.sourceHashes, 'baseline.sourceHashes')
  if (!Array.isArray(base.findings)) throw new Error('Missing baseline findings.')
  const affected = new Set<string>()
  for (const finding of base.findings) {
    const { file, start } = record(finding, 'baseline.findings[]')
    if (typeof file !== 'string' || typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0) {
      throw new Error('Invalid baseline finding location.')
    }
    affected.add(file + '#' + start)
  }
  for (const origin of added) result.set(origin.id, { previouslyClear: 0, unmatched: 0 })
  for (const finding of current.findings) {
    const { file, start } = finding
    for (const path of finding.paths) {
      const impact = result.get(path.originId)
      if (!impact) continue
      if (!hashes[file] || hashes[file] !== current.sourceHashes[file]) impact.unmatched++
      else if (!affected.has(file + '#' + start)) impact.previouslyClear++
    }
  }
  return result
}

export function parseBaseline(input: unknown, current: ProjectReport): Baseline {
  const base = record(input, 'baseline')
  if (base.complete !== true) throw new Error('Incomplete baseline. Regenerate it with a full scan.')
  for (const key of [
    'schemaVersion',
    'analysisVersion',
    'typescriptVersion',
    'projectId',
    'compilerHash',
  ] as const) {
    if (base[key] !== current[key] || base[key] === undefined) {
      if (key === 'compilerHash') {
        throw new Error(
          'Incompatible baseline (compilerHash). Match TypeScript compiler options, file selection and project references, then rescan both revisions.',
        )
      }
      if (key === 'projectId') {
        throw new Error(
          'Incompatible baseline (projectId). Check --project or set the same --project-id for equivalent checkouts.',
        )
      }
      throw new Error(`Incompatible baseline (${key}). Regenerate it with the same project and toolchain.`)
    }
  }
  if (!isDeepStrictEqual(base.settings, current.settings)) {
    throw new Error(
      'Incompatible baseline (settings). Use the same --mode, --include-tests, origin exceptions and analysis limits.',
    )
  }
  const coverage = record(base.coverage, 'baseline.coverage')
  if (!Array.isArray(base.origins))
    throw new Error('Missing baseline origins. Regenerate it with a full scan.')
  const newOrigins = addedOrigins(base.origins, current.origins)
  return {
    references: counts(coverage.references, 'references'),
    symbols: counts(coverage.symbols, 'symbols'),
    originCount: base.origins.length,
    newOrigins,
    impact: compareUses(base, current, newOrigins),
  }
}

export function checkCoverage(
  current: Pick<Baseline, Metric>,
  policy: Policy,
  baseline?: Baseline,
  displayFile = (file: string) => file,
): string[] {
  const failures: string[] = []
  for (const metric of metrics) {
    const rule = policy[metric]
    if (rule?.minimum === undefined && !rule?.preventDecrease) continue
    const { clear, total } = current[metric]
    if (!total) {
      const needed = metric === 'symbols' ? 'references with resolved symbols' : 'value references'
      throw new Error(
        `No eligible ${metric} in the current scan. Check that --project includes files with ${needed}, or disable the ${metric} checks.`,
      )
    }
    if (rule.minimum !== undefined && (100 * clear) / total < rule.minimum) {
      failures.push(`${metric} coverage is below the ${rule.minimum}% minimum`)
    }
    if (rule.preventDecrease) {
      if (!baseline) throw new Error('preventDecrease requires --baseline <report.json>.')
      const base = baseline[metric]
      if (!base.total) {
        throw new Error(
          `No eligible ${metric} in the baseline. Verify the base project or turn off ${metric}.preventDecrease until the baseline has ${metric}.`,
        )
      }
      // Avoid both display rounding and floating-point ties on large denominators.
      if (BigInt(clear) * BigInt(base.total) < BigInt(base.clear) * BigInt(total)) {
        failures.push(`${metric} coverage decreased from ${base.clear}/${base.total} to ${clear}/${total}`)
      }
    }
  }
  if (policy.origins?.preventNew) {
    if (!baseline) throw new Error('origins.preventNew requires --baseline <report.json>.')
    const { newOrigins } = baseline
    if (newOrigins.length) {
      const first = newOrigins[0]
      const noun = newOrigins.length === 1 ? 'origin' : 'origins'
      const source = first.packageName ? `${first.packageName} ` : ''
      failures.push(
        `${newOrigins.length} new ${noun} of any, including ${source}${first.label} (${displayFile(first.file)}:${first.line}:${first.column})`,
      )
    }
  }
  return failures
}
