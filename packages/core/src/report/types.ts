/** All paths are relative to the project directory. Lines and columns are one-based. */
export interface Location {
  file: string
  line: number
  column: number
}

export interface Origin extends Location {
  id: string
  /** Stable across line shifts. More than one source can share the same key. */
  key: string
  label: string
  packageName?: string
  /** False if only the nearest relevant use/declaration could be identified. */
  exact: boolean
}

export interface TypePath {
  originId: string
  classification: 'direct' | 'structural' | 'incidental'
  /** Includes both the identifier and the terminal "any". */
  segments: string[]
}

export interface Reference extends Location {
  name: string
  /** Zero-based half-open UTF-16 offsets. */
  start: number
  end: number
  symbolId: string | null
}

export interface Finding extends Reference {
  paths: TypePath[]
}

export interface AnalysisIssue {
  message: string
  file?: string
  line?: number
  column?: number
}

export interface FileAnalysis {
  suppressed: SuppressionSummary
  complete: boolean
  findings: Finding[]
  origins: Origin[]
  issues: AnalysisIssue[]
}

export interface Metric {
  clear: number
  total: number
}

export interface Coverage {
  references: Metric
  symbols: Metric
  unresolvedSymbols: number
}

export interface OriginException {
  package: string
  member: string
  reason: string
}

export interface SuppressionSummary {
  /** References with all paths waived. Partially waived references still count. */
  references: number
  paths: number
  rules: (OriginException & { matches: number })[]
}

export interface AnalysisOptions {
  /** Focused omits incidental members. Exhaustive retains them for audits. */
  mode?: 'focused' | 'exhaustive'
  /** Count conventional test files as well as application files. Defaults to false. */
  includeTests?: boolean
  /** Exact package and declaration matches. Direct any references always remain. */
  ignoreOrigins?: readonly OriginException[]
}

export interface ProjectReport extends FileAnalysis {
  schemaVersion: 3
  analysisVersion: 3
  settings: {
    mode: 'focused' | 'exhaustive'
    includeTests: boolean
    ignoreOrigins: Pick<OriginException, 'package' | 'member'>[]
    maxDepth: number
    maxEdges: number
    signatures: 'parameters-and-results'
    dependencies: 'include-types'
  }
  typescriptVersion: string
  project: string
  projectId: string
  compilerHash: string
  /** Project-relative paths and content digests for matching unchanged files. */
  sourceHashes: Record<string, string>
  coverage: Coverage
}

export type Inspection =
  | { status: 'clear'; reference: Reference }
  | { status: 'affected'; finding: Finding; origins: Origin[] }
  | { status: 'incomplete'; reference: Reference; issues: AnalysisIssue[] }
