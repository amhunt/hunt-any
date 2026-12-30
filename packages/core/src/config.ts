import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { AnalysisOptions, OriginException, SuppressionSummary } from './report/types.js'

function object(value: unknown, keys: string[], at: string) {
  if (!value || Array.isArray(value) || typeof value !== 'object')
    throw new Error('Expected an object for ' + at)
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error('Unknown setting ' + at + '.' + key)
  }
  return value as Record<string, unknown>
}

function exceptions(raw: unknown): OriginException[] {
  if (!Array.isArray(raw)) throw new Error('ignoreOrigins must be an array.')
  const seen = new Set<string>()
  const result = raw.map((entry, i) => {
    const at = 'ignoreOrigins[' + i + ']'
    const item = object(entry, ['package', 'member', 'reason'], at)
    const field = (key: string) => {
      const value = item[key]
      if (typeof value !== 'string' || !value.trim())
        throw new Error(at + '.' + key + ' must be a non-empty string.')
      return value.trim()
    }
    const rule = { package: field('package'), member: field('member'), reason: field('reason') }
    if (rule.package.includes('*') || rule.member.includes('*'))
      throw new Error(at + ' requires exact names.')
    const id = selector(rule)
    if (seen.has(id)) throw new Error('Duplicate origin exception at ' + at)
    seen.add(id)
    return rule
  })
  return result.sort((a, b) => (selector(a) < selector(b) ? -1 : 1))
}

export function selector(rule: Pick<OriginException, 'package' | 'member'>) {
  return JSON.stringify([rule.package, rule.member])
}

export function settings({ mode = 'focused', includeTests = false, ignoreOrigins = [] }: AnalysisOptions) {
  if (mode !== 'focused' && mode !== 'exhaustive') throw new Error('Unknown analysis mode: ' + mode)
  if (typeof includeTests !== 'boolean') throw new Error('includeTests must be a boolean.')
  return { mode, includeTests, ignoreOrigins: exceptions(ignoreOrigins) }
}

export function emptySummary(rules: readonly OriginException[]): SuppressionSummary {
  return { references: 0, paths: 0, rules: rules.map(rule => ({ ...rule, matches: 0 })) }
}

export interface Config {
  analysis: AnalysisOptions
  projectId?: string
  policy?: Record<string, unknown>
}

export const configName = 'hunt-any.config.json'

export function projectPath(project: string) {
  const path = resolve(project)
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ? join(path, 'tsconfig.json') : path
}

export function readConfig(directory: string, file?: string | false): Config {
  if (file === false) return { analysis: {} }
  const path = file ?? join(directory, configName)
  if (!file && !existsSync(path)) return { analysis: {} }
  const text = readFileSync(path, 'utf8')
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('Invalid JSON in ' + path)
  }
  const policyKeys = ['references', 'symbols', 'origins']
  const data = object(raw, ['mode', 'includeTests', 'ignoreOrigins', 'projectId', ...policyKeys], 'config')
  const policy = Object.fromEntries(Object.entries(data).filter(([key]) => policyKeys.includes(key)))
  const { projectId } = data
  if (projectId !== undefined && (typeof projectId !== 'string' || !projectId.trim())) {
    throw new Error('projectId must be a non-empty string.')
  }
  return {
    analysis: settings(data as AnalysisOptions),
    projectId,
    policy: Object.keys(policy).length ? policy : undefined,
  }
}
