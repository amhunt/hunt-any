import { dirname, relative, resolve } from 'node:path'
import type { Finding, Origin, ProjectReport, TypePath } from '../index.js'
import { metrics, type Baseline, type Policy } from './policy.js'

function percentage({ clear, total }: Baseline['references']): string {
  return total ? `${((100 * clear) / total).toFixed(2)}%` : 'n/a'
}

function comparison(current: Baseline['references'], base: Baseline['references']): string {
  const label = `base ${percentage(base)} (${base.clear}/${base.total})`
  if (!current.total || !base.total) return label
  const change = 100 * (current.clear / current.total - base.clear / base.total)
  return `${label}  ${change > 0 ? '+' : ''}${change.toFixed(2)} pp`
}

interface Group {
  origin: Origin
  example: Finding
  path: TypePath
  references: number
  symbols: Set<string>
}

function groupByOrigin(report: ProjectReport, added: ReadonlySet<string>): Group[] {
  const origins = new Map(report.origins.map(origin => [origin.id, origin]))
  const groups = new Map<string, Group>()
  for (const finding of report.findings) {
    const seen = new Set<string>()
    for (const path of finding.paths) {
      if (seen.has(path.originId)) continue
      seen.add(path.originId)
      let group = groups.get(path.originId)
      if (!group) {
        const origin = origins.get(path.originId)
        if (!origin) throw new Error(`Unknown origin in analysis report: ${path.originId}`)
        group = { origin, example: finding, path, references: 0, symbols: new Set() }
        groups.set(path.originId, group)
      }
      group.references++
      if (finding.symbolId !== null) group.symbols.add(finding.symbolId)
    }
  }
  return [...groups.values()].sort(
    (a, b) => Number(added.has(b.origin.id)) - Number(added.has(a.origin.id)) || b.references - a.references,
  )
}

function count(n: number, noun: string) {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}

export function displayPath(project: string) {
  return (file: string) => relative(process.cwd(), resolve(dirname(project), file)).replaceAll('\\', '/')
}

export function renderReport(report: ProjectReport, limit: number, policy?: Policy, base?: Baseline): string {
  const display = displayPath(report.project)
  const { mode, includeTests } = report.settings
  const scope = includeTests ? 'tests included' : 'tests excluded'
  const lines = [`${report.project}  (TypeScript ${report.typescriptVersion})  ${mode}  ${scope}`]
  if (!report.complete) lines.push('INCOMPLETE — partial results only')
  for (const metric of metrics) {
    const current = report.coverage[metric]
    const rule = policy?.[metric]
    const columns = [
      metric.padEnd(10),
      percentage(current).padStart(7),
      `${current.clear}/${current.total} clear`,
    ]
    if (base) columns.push(comparison(current, base[metric]))
    if (rule?.minimum !== undefined) columns.push(`min ${rule.minimum}%`)
    if (rule?.preventDecrease) columns.push('reject decreases')
    lines.push(columns.join('  '))
  }
  if (report.coverage.unresolvedSymbols) {
    lines.push(
      `${count(report.coverage.unresolvedSymbols, 'reference')} without a resolved symbol excluded from symbol coverage`,
    )
  }

  if (report.suppressed?.rules.length) {
    const { references, paths, rules } = report.suppressed
    lines.push(`Exceptions suppressed ${count(paths, 'path')} and cleared ${count(references, 'reference')}.`)
    if (report.complete) {
      for (const rule of rules) {
        if (!rule.matches) lines.push(`Unused exception: ${rule.package}  ${rule.member}`)
      }
    }
  }
  const added = new Set<string>()
  if (base && report.complete) {
    for (const origin of base.newOrigins) added.add(origin.id)
    const rule = policy?.origins?.preventNew ? '  reject new origins' : ''
    lines.push(
      `origins     ${report.origins.length}  base ${base.originCount}  ${count(added.size, 'new origin')}${rule}`,
    )
  }

  if (report.findings.length && limit) {
    const groups = groupByOrigin(report, added)
    lines.push(
      '',
      `${count(report.findings.length, 'affected reference')} from ${count(groups.length, 'origin')}`,
    )
    for (const { origin, example, path, references, symbols } of groups.slice(0, limit)) {
      const pkg = origin.packageName ? `${origin.packageName}  ` : ''
      const hint = origin.exact ? '' : 'nearest known location: '
      const marker = added.has(origin.id) ? 'NEW  ' : ''
      const impact = base?.impact.get(origin.id)
      const previous = impact
        ? `, ${impact.previouslyClear} previously clear` +
          (impact.unmatched ? `, ${impact.unmatched} in new or edited files` : '')
        : ''
      lines.push(
        '',
        `${marker}${pkg}${origin.label}  (${hint}${display(origin.file)}:${origin.line}:${origin.column})`,
        `  ${count(references, 'reference')}, ${count(symbols.size, 'symbol')}${previous}`,
        `  ${display(example.file)}:${example.line}:${example.column}  ${path.segments.join(' → ')}  [${path.classification}]`,
      )
    }
    if (groups.length > limit)
      lines.push('', `${count(groups.length - limit, 'more origin')}. Use --json for all locations.`)
  }
  for (const issue of report.issues.slice(0, 10)) {
    const location = [issue.file && display(issue.file), issue.line, issue.column].filter(Boolean).join(':')
    lines.push(`${location ? `${location}: ` : ''}${issue.message}`)
  }
  if (report.issues.length > 10)
    lines.push(`${report.issues.length - 10} more issues. Use --json for all details.`)
  return lines.join('\n')
}
