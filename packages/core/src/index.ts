import { createHash } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import ts from 'typescript'
import { traversalLimits, TypeGraph } from './analysis/graph.js'
import { selectedCall } from './analysis/calls.js'
import { SourceMap } from './analysis/origins.js'
import { projectIdentity } from './compiler/project.js'
import { emptySummary, projectPath, readConfig, selector, settings } from './config.js'
import { collectReferences, referenceType } from './compiler/references.js'
import type {
  AnalysisIssue,
  AnalysisOptions,
  FileAnalysis,
  Finding,
  Inspection,
  Origin,
  ProjectReport,
  Reference,
  TypePath,
} from './report/types.js'

export type * from './report/types.js'

export interface ProjectOptions extends AnalysisOptions {
  /** A TypeScript config file or its directory. Defaults to the current directory. */
  project?: string
  /** Override automatic project identity across CI checkouts. */
  projectId?: string
  /** Override the config location or disable file discovery. */
  config?: string | false
}

export interface Analyzer {
  /** Analyze the snapshot loaded by createAnalyzer. */
  scan(): ProjectReport
  /** Files are resolved relative to the tsconfig. Null means the offset is not a value reference. */
  inspectReference(position: { file: string; offset: number }): Inspection | null
  stats(): { expandedTypes: number }
}

interface FileResult extends FileAnalysis {
  references: Reference[]
  byStart: Map<number, Finding>
  incomplete: Map<number, AnalysisIssue[]>
}

function byLocation(a: { file: string; line: number; column: number }, b: typeof a) {
  return a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.column - b.column
}

function directoryOf(program: ts.Program) {
  const config = program.getCompilerOptions().configFilePath
  return typeof config === 'string' ? dirname(config) : program.getCurrentDirectory()
}

class Session {
  private readonly checker: ts.TypeChecker
  private readonly sources: SourceMap
  readonly graph: TypeGraph
  private readonly exceptions = new Map<string, number>()
  private readonly files = new Map<ts.SourceFile, FileResult>()

  constructor(
    readonly program: ts.Program,
    readonly options: Required<AnalysisOptions>,
  ) {
    this.checker = program.getTypeChecker()
    this.sources = new SourceMap(program, directoryOf(program))
    this.graph = new TypeGraph(program, options.mode)
    options.ignoreOrigins.forEach((rule, i) => this.exceptions.set(selector(rule), i))
  }

  includes(file: ts.SourceFile): boolean {
    const path = this.sources.file(file)
    return (
      this.options.includeTests ||
      !/(?:^|\/)(?:__tests__|tests?)\/|\.(?:spec|test|pw|cy|e2e)\.[cm]?tsx?$/.test(path)
    )
  }

  file(source: ts.SourceFile): FileResult {
    const cached = this.files.get(source)
    if (cached) return cached
    const suppressed = emptySummary(this.options.ignoreOrigins)
    const references: Reference[] = []
    const findings: Finding[] = []
    const origins = new Map<string, Origin>()
    const issues: AnalysisIssue[] = []
    const incomplete = new Map<number, AnalysisIssue[]>()
    for (const node of this.includes(source) ? collectReferences(source) : []) {
      const symbol = this.sources.symbol(node)
      const ref: Reference = {
        ...this.sources.location(node),
        name: node.text,
        start: node.getStart(source),
        end: node.end,
        symbolId: this.sources.symbolId(symbol),
      }
      references.push(ref)
      const type = referenceType(this.checker, node)
      const call = selectedCall(this.checker, node)
      const qualifier = !call && this.graph.policy.qualifier(node, type)
      if (qualifier && this.options.mode === 'focused') continue
      const paths = new Map<string, TypePath>()
      const errors = new Set<string>()
      const ignored = new Set<string>()
      for (const { steps, reason } of this.graph.paths(call?.signature ?? type)) {
        if (reason) {
          errors.add(reason)
          continue
        }
        const classification =
          steps.length === 0
            ? 'direct'
            : qualifier || steps.some(edge => edge.incidental)
              ? 'incidental'
              : 'structural'
        const origin = this.sources.origin(node, symbol, steps, call)
        if (classification !== 'direct' && origin.packageName && this.exceptions.size) {
          const rule = this.exceptions.get(selector({ package: origin.packageName, member: origin.label }))
          if (rule !== undefined) {
            if (!ignored.has(origin.id)) {
              ignored.add(origin.id)
              suppressed.paths++
              suppressed.rules[rule].matches++
            }
            continue
          }
        }
        origins.set(origin.id, origin)
        const segments = [ref.name, ...steps.map(e => e.label).filter(Boolean), 'any']
        const previous = paths.get(origin.id)
        if (
          !previous ||
          (previous.classification === 'incidental' && classification !== 'incidental') ||
          (previous.classification === classification && segments.length < previous.segments.length)
        ) {
          paths.set(origin.id, { originId: origin.id, segments, classification })
        }
      }
      if (errors.size) {
        const problems = [...errors].map(message => ({
          ...this.sources.location(node),
          message: node.text + ': ' + message,
        }))
        incomplete.set(ref.start, problems)
        issues.push(...problems)
      }
      if (ignored.size && !paths.size && !errors.size) suppressed.references++
      if (paths.size) findings.push({ ...ref, paths: [...paths.values()] })
    }
    const result: FileResult = {
      references,
      findings,
      suppressed,
      byStart: new Map(findings.map(f => [f.start, f])),
      origins: [...origins.values()].sort(byLocation),
      complete: issues.length === 0,
      issues,
      incomplete,
    }
    this.files.set(source, result)
    return result
  }

  inspect(source: ts.SourceFile, offset: number): Inspection | null {
    const result = this.file(source)
    if (!Number.isInteger(offset) || offset < 0 || offset >= source.end) return null
    let low = 0,
      high = result.references.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (result.references[mid].end <= offset) low = mid + 1
      else high = mid
    }
    const reference = result.references[low]
    if (!reference || reference.start > offset) return null
    const finding = result.byStart.get(reference.start)
    if (finding) {
      const keys = new Set(finding.paths.map(p => p.originId))
      return { status: 'affected', finding, origins: result.origins.filter(o => keys.has(o.id)) }
    }
    const issues = result.incomplete.get(reference.start)
    return issues ? { status: 'incomplete', reference, issues } : { status: 'clear', reference }
  }

  scan(identity: ReturnType<typeof projectIdentity>): ProjectReport {
    const suppressed = emptySummary(this.options.ignoreOrigins)
    const issues: AnalysisIssue[] = []
    const findings: Finding[] = []
    const origins = new Map<string, Origin>()
    const symbols = new Map<string, boolean>()
    let total = 0,
      clear = 0,
      unresolvedSymbols = 0
    const files = this.program
      .getSourceFiles()
      .filter(
        s =>
          !s.isDeclarationFile &&
          this.includes(s) &&
          !this.program.isSourceFileFromExternalLibrary(s) &&
          /\.[cm]?tsx?$/i.test(s.fileName),
      )

    const diagnostics = [
      ...this.program.getOptionsDiagnostics(),
      ...this.program.getGlobalDiagnostics(),
      ...this.program.getSyntacticDiagnostics().filter(d => !d.file || this.includes(d.file)),
    ]
    // A missing dependency can erase the very types we are trying to measure.
    for (const file of files) {
      for (const d of this.program.getSemanticDiagnostics(file)) {
        if ([2307, 2304, 2503, 2688, 2792, 6059, 6305, 6307].includes(d.code)) diagnostics.push(d)
      }
    }
    for (const d of diagnostics) {
      if (d.category !== ts.DiagnosticCategory.Error) continue
      const issue: AnalysisIssue = {
        message: 'TS' + d.code + ': ' + ts.flattenDiagnosticMessageText(d.messageText, '\n'),
      }
      if (d.file) {
        issue.file = this.sources.file(d.file)
        const pos = d.file.getLineAndCharacterOfPosition(d.start ?? 0)
        issue.line = pos.line + 1
        issue.column = pos.character + 1
      }
      issues.push(issue)
    }
    if (!files.length)
      issues.push({ message: 'No TypeScript implementation files. Select a project with source files.' })
    for (const file of files) {
      const result = this.file(file)
      suppressed.references += result.suppressed.references
      suppressed.paths += result.suppressed.paths
      result.suppressed.rules.forEach((rule, i) => {
        suppressed.rules[i].matches += rule.matches
      })
      for (const ref of result.references) {
        total++
        const ok = !result.byStart.has(ref.start) && !result.incomplete.has(ref.start)
        if (ok) clear++
        if (ref.symbolId === null) unresolvedSymbols++
        else symbols.set(ref.symbolId, ok && symbols.get(ref.symbolId) !== false)
      }
      findings.push(...result.findings)
      for (const o of result.origins) origins.set(o.id, o)
      issues.push(...result.issues)
    }
    return {
      ...identity,
      suppressed,
      schemaVersion: 3,
      analysisVersion: 3,
      typescriptVersion: ts.version,
      sourceHashes: Object.fromEntries(
        files.map(f => [this.sources.file(f), createHash('sha256').update(f.text).digest('hex')]),
      ),
      settings: {
        ...this.options,
        ...traversalLimits,
        signatures: 'parameters-and-results',
        dependencies: 'include-types',
        ignoreOrigins: this.options.ignoreOrigins.map(({ package: pkg, member }) => ({
          package: pkg,
          member,
        })),
      },
      complete: issues.length === 0,
      issues,
      coverage: {
        references: { clear, total },
        symbols: { clear: [...symbols.values()].filter(Boolean).length, total: symbols.size },
        unresolvedSymbols,
      },
      findings: findings.sort(byLocation),
      origins: [...origins.values()].sort(byLocation),
    }
  }
}

// The lint host owns the lifetime of the program and its cache.
const sessions = new WeakMap<ts.Program, Map<string, Session>>()
const defaults = new WeakMap<ts.Program, AnalysisOptions>()

/** Reuse the caller's typed program and inspect only one file. */
export function analyzeFile(
  program: ts.Program,
  sourceFile: ts.SourceFile,
  options: AnalysisOptions = {},
): FileAnalysis {
  if (program.getSourceFile(sourceFile.fileName) !== sourceFile) {
    throw new Error('The source file must belong to the supplied TypeScript program.')
  }
  if (!defaults.has(program)) defaults.set(program, readConfig(directoryOf(program)).analysis)
  const resolved = settings({ ...defaults.get(program), ...options })
  const key = JSON.stringify(resolved)
  let cache = sessions.get(program)
  if (!cache) {
    cache = new Map()
    sessions.set(program, cache)
  }
  let session = cache.get(key)
  if (!session) {
    session = new Session(program, resolved)
    cache.set(key, session)
  }
  const { complete, issues, findings, origins, suppressed } = session.file(sourceFile)
  return { complete, issues, findings, origins, suppressed }
}

export function createAnalyzer({
  project = 'tsconfig.json',
  config: file,
  projectId,
  ...options
}: ProjectOptions = {}): Analyzer {
  const config = projectPath(project)
  const fail = (d: ts.Diagnostic): never => {
    throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'))
  }
  const parsed = ts.getParsedCommandLineOfConfigFile(
    config,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: fail,
    },
  )
  if (!parsed) throw new Error('Cannot read ' + config)
  if (parsed.errors.length) fail(parsed.errors[0])
  const program = ts.createProgram({
    rootNames: parsed.fileNames,
    options: parsed.options,
    projectReferences: parsed.projectReferences,
  })
  const defaults = readConfig(dirname(config), file)
  const session = new Session(program, settings({ ...defaults.analysis, ...options }))
  const identity = projectIdentity(config, parsed.options, projectId ?? defaults.projectId, parsed)
  return {
    scan: () => session.scan(identity),
    stats: () => ({ expandedTypes: session.graph.size }),
    inspectReference({ file, offset }) {
      const source = program.getSourceFile(resolve(dirname(config), file))
      if (!source) throw new Error('File outside the project: ' + file)
      return session.inspect(source, offset)
    },
  }
}

export async function analyzeProject(options: ProjectOptions = {}): Promise<ProjectReport> {
  return createAnalyzer(options).scan()
}
