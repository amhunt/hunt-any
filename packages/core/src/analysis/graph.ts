import ts from 'typescript'
import { signatureEdges } from './calls.js'
import { ExposurePolicy } from './exposure.js'
import { PartialTypes } from './partial.js'
import type { AnalysisOptions } from '../report/types.js'

// A selected signature is its own root. Calls with different substitutions
// must never reuse the cached paths of the uninstantiated function.
type Root = ts.Type | ts.Signature

function isType(root: Root): root is ts.Type {
  return 'flags' in root && 'getCallSignatures' in root
}

/** Edges describe an instantiated shape. An origin is a source location, never a type ID. */
export interface Edge {
  label: string
  type: ts.Type
  declaration?: ts.Declaration
  slot?: number
  incidental?: boolean
}

export interface Trail {
  steps: Edge[]
  reason?: string
}

interface Vertex {
  edges: Edge[]
  parents: Set<Vertex>
  affected: boolean
  reason?: string
  expanded: boolean
  settled: boolean
}

// Expanding generic types can create a fresh instance on every step, even
// when the source type has a single recursive property.
export const traversalLimits = { maxDepth: 128, maxEdges: 50_000 } as const
const { maxDepth, maxEdges } = traversalLimits
const depthLimit = 'Type expansion exceeded ' + maxDepth + ' levels.'
const workLimit = 'Type expansion exceeded ' + maxEdges + ' edges.'

function intrinsic(type: ts.Type) {
  return (type as ts.Type & { intrinsicName?: string }).intrinsicName
}

function isReference(type: ts.Type): type is ts.TypeReference {
  return (
    !!(type.flags & ts.TypeFlags.Object) && !!((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference)
  )
}

function visible(symbol: ts.Symbol) {
  return !symbol.declarations?.some(
    d =>
      ts.getCombinedModifierFlags(d) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected) ||
      ('name' in d && d.name && ts.isPrivateIdentifier(d.name as ts.Node)),
  )
}

const contents = new Map<string, string[]>([
  ['Promise', ['await']],
  ['PromiseLike', ['await']],
  ['ArrayLike', ['[number]']],
  ['ReadonlyArray', ['[number]']],
  ['Array', ['[number]']],
  ['Set', ['value']],
  ['ReadonlySet', ['value']],
  ['WeakSet', ['value']],
  ['Map', ['key', 'value']],
  ['ReadonlyMap', ['key', 'value']],
  ['WeakMap', ['key', 'value']],
  ['Iterable', ['value']],
  ['Iterator', ['value']],
  ['IterableIterator', ['value']],
  ['Generator', ['value']],
  ['AsyncIterable', ['value']],
  ['AsyncIterator', ['value']],
  ['AsyncIterableIterator', ['value']],
  ['AsyncGenerator', ['value']],
])

/**
 * Per-program graph. An edge back to a vertex currently being expanded must
 * not be cached as a negative result. Propagate evidence in reverse instead.
 */
export class TypeGraph {
  private readonly nodes = new Map<Root, Vertex>()
  private readonly trails = new Map<Root, Trail[]>()
  private readonly partials = new PartialTypes()
  private readonly openReferences = new Map<ts.GenericType, Map<ts.Symbol, ts.Type>>()
  private readonly anyArguments = new Map<ts.Type, boolean>()
  private readonly checker: ts.TypeChecker
  private readonly program: ts.Program

  readonly policy: ExposurePolicy

  constructor(
    program: ts.Program,
    private readonly mode: AnalysisOptions['mode'] = 'exhaustive',
  ) {
    this.policy = new ExposurePolicy(program)
    this.program = program
    this.checker = program.getTypeChecker()
  }

  get size() {
    return this.nodes.size
  }

  private builtin(d: ts.Declaration) {
    return this.program.isSourceFileDefaultLibrary(d.getSourceFile())
  }

  // A generic method like pipeThrough<T>(): Stream<T> produces a new compiler
  // type for the same unconstrained T on each visit. Close this cycle using
  // the parameter's symbol. Keep concrete and constrained arguments distinct.
  private canonical(type: ts.Type): ts.Type {
    type = this.partials.canonical(type)
    if (!isReference(type)) return type
    const args = this.checker.getTypeArguments(type)
    if (
      args.length !== 1 ||
      !args[0].isTypeParameter() ||
      !args[0].symbol ||
      this.checker.getBaseConstraintOfType(args[0])
    )
      return type
    let instances = this.openReferences.get(type.target)
    if (!instances) {
      instances = new Map()
      this.openReferences.set(type.target, instances)
    }
    const cached = instances.get(args[0].symbol)
    if (cached) return cached
    instances.set(args[0].symbol, type)
    return type
  }

  // Only a substitution can make the origin of an otherwise identical shape
  // depend on the incoming path. Avoid enumerating all routes through a large
  // recursive API just because it contains a single affected member.
  private carriesAny(type: ts.Type, depth = 0): boolean {
    if (type.flags & ts.TypeFlags.Any || depth >= maxDepth) return true
    const cached = this.anyArguments.get(type)
    if (cached !== undefined) return cached
    // If a type argument points back to itself, preserve both routes until
    // we know whether a different branch supplies an argument of type any.
    this.anyArguments.set(type, true)
    const nested = (argument: ts.Type) => this.carriesAny(argument, depth + 1)
    const hasAny =
      !!type.aliasTypeArguments?.some(nested) ||
      (type.isUnionOrIntersection() && type.types.some(nested)) ||
      (isReference(type) && this.checker.getTypeArguments(type).some(nested))
    this.anyArguments.set(type, hasAny)
    return hasAny
  }

  private edges(type: Root): Edge[] {
    const checker = this.checker
    if (!isType(type)) return signatureEdges(checker, type, d => this.builtin(d))
    if (type.isUnionOrIntersection()) {
      return type.types.map(t => ({ label: '', type: t }))
    }
    if (type.flags & ts.TypeFlags.TypeParameter) {
      const bound = checker.getBaseConstraintOfType(type)
      return bound ? [{ label: 'constraint', type: bound }] : []
    }
    // Never traverse apparent members on primitive types.
    if (!(type.flags & ts.TypeFlags.Object)) return []
    const symbol = type.getSymbol()
    if (checker.isTupleType(type)) {
      return checker.getTypeArguments(type as ts.TypeReference).map((t, i) => ({
        label: '[' + i + ']',
        type: t,
        slot: i,
      }))
    }
    if (symbol?.declarations?.some(d => this.builtin(d))) {
      const labels = contents.get(symbol.getName())
      if (labels && isReference(type)) {
        return checker
          .getTypeArguments(type)
          .slice(0, labels.length)
          .map((t, i) => ({ label: labels[i], type: t, slot: i }))
      }
    }
    const namespace = this.policy.namespace(type)
    if (namespace && this.mode === 'focused') return []
    const edges: Edge[] = []
    for (const prop of checker.getPropertiesOfType(type)) {
      if (!visible(prop)) continue
      const d = prop.valueDeclaration ?? prop.declarations?.[0]
      if (d && this.builtin(d)) continue
      if (d && ts.isSetAccessorDeclaration(d) && !prop.declarations?.some(ts.isGetAccessorDeclaration))
        continue
      const incidental = namespace || this.policy.member(type, prop, d)
      if (incidental && this.mode === 'focused') continue
      const name = (d as ts.NamedDeclaration | undefined)?.name
      const label = name && ts.isComputedPropertyName(name) ? name.getText() : prop.getName()
      edges.push({ label, type: checker.getTypeOfSymbol(prop), declaration: d, incidental })
    }
    for (const info of checker.getIndexInfosOfType(type)) {
      const incidental = !!info.declaration && this.builtin(info.declaration)
      if (incidental && this.mode === 'focused') continue
      edges.push({
        incidental,
        label: '[' + checker.typeToString(info.keyType) + ']',
        type: info.type,
        declaration: info.declaration,
        slot: type.aliasSymbol?.getName() === 'Record' ? 1 : undefined,
      })
    }
    // Constructor types stored as metadata (e.g. a buffer's ArrayConstructor)
    // carry broad fallback overloads. Actual invocations enter through the
    // selected signature above and always keep their instantiated results.
    const constructor =
      type.getConstructSignatures().length > 0 && !!symbol?.declarations?.some(d => this.builtin(d))
    if (!constructor || this.mode === 'exhaustive') {
      for (const sig of [...type.getCallSignatures(), ...type.getConstructSignatures()]) {
        const signature = signatureEdges(checker, sig, d => this.builtin(d))
        if (constructor) for (const edge of signature) edge.incidental = true
        edges.push(...signature)
      }
    }
    return edges
  }

  private node(type: Root): Vertex {
    let node = this.nodes.get(type)
    if (!node) {
      node = { edges: [], parents: new Set(), affected: false, expanded: false, settled: false }
      this.nodes.set(type, node)
    }
    return node
  }

  private expand(root: Root): string | undefined {
    if (this.node(root).settled) return
    const queue = [{ type: root, depth: 0 }]
    const queued = new Set([root])
    const hits: Vertex[] = []
    let limit: string | undefined
    let work = 0
    for (let i = 0; i < queue.length; i++) {
      const { type: t, depth } = queue[i]
      const node = this.node(t)
      if (isType(t) && t.flags & ts.TypeFlags.Any) {
        if (intrinsic(t) === 'error' || intrinsic(t) === 'unresolved') {
          node.reason = 'TypeScript could not resolve this type.'
        }
        hits.push(node)
        continue
      }
      // After exhausting the budget, still process queued terminal hits.
      if (limit === workLimit) continue
      if (!node.expanded) {
        try {
          node.edges = this.edges(t)
          for (const edge of node.edges) edge.type = this.canonical(edge.type)
        } catch (error) {
          if (!(error instanceof RangeError)) throw error
          node.reason = 'TypeScript could not expand this type within its recursion limit.'
          hits.push(node)
        }
        node.expanded = true
      }
      for (const edge of node.edges) {
        if (++work > maxEdges) {
          limit = workLimit
          break
        }
        const child = this.node(edge.type)
        if (child.affected) hits.push(node)
        child.parents.add(node)
        if (child.settled || queued.has(edge.type)) continue
        if (depth >= maxDepth) {
          limit = depthLimit
          continue
        }
        queued.add(edge.type)
        queue.push({ type: edge.type, depth: depth + 1 })
      }
    }
    // Newly attached parents can point at a previously analyzed child.
    for (let i = 0; i < hits.length; i++) {
      const node = hits[i]
      if (node.affected) continue
      node.affected = true
      for (const parent of node.parents) hits.push(parent)
    }
    // A cutoff is local to the root. A later direct query of a type near the
    // frontier gets the full budget, without discarding cached outgoing edges.
    if (!limit) {
      for (const item of queue) this.node(item.type).settled = true
    }
    return limit
  }

  paths(type: Root): Trail[] {
    if (isType(type)) type = this.canonical(type)
    const cached = this.trails.get(type)
    if (cached) return cached
    let limit = this.expand(type)
    const result: Trail[] = []
    const queue: { type: Root; steps: Edge[]; replay: boolean; incidental: boolean }[] = [
      { type, steps: [], replay: false, incidental: false },
    ]
    // A short incidental path must not hide a longer structural path to the
    // same declaration in exhaustive reports.
    const sets = () => ({ visited: new Set<ts.Type>(), directOrigins: new Set<ts.Declaration>() })
    const structural = sets(),
      incidentalPaths = sets()
    let work = 0
    // Detect cycles on the current path. Distinct members can point at the
    // same Box<any> instance while introducing any at two different sites.
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i]
      const current = this.node(item.type)
      if (!current.affected) continue
      if (current.reason || (isType(item.type) && item.type.flags & ts.TypeFlags.Any)) {
        result.push({ steps: item.steps, reason: current.reason })
        continue
      }
      if (limit === workLimit) continue
      for (const edge of current.edges) {
        if (++work > maxEdges) {
          limit = workLimit
          break
        }
        if (!this.nodes.get(edge.type)?.affected) continue
        if (edge.type === type || item.steps.some(step => step.type === edge.type)) continue
        // An explicit member annotation shared by hundreds of inherited
        // types is always the same origin, unlike a substituted parameter.
        const incidental = item.incidental || !!edge.incidental
        const { visited, directOrigins } = incidental ? incidentalPaths : structural
        const declaration = edge.declaration as (ts.Declaration & { type?: ts.TypeNode }) | undefined
        if (edge.type.flags & ts.TypeFlags.Any && declaration?.type?.kind === ts.SyntaxKind.AnyKeyword) {
          if (directOrigins.has(declaration)) continue
          directOrigins.add(declaration)
        }
        // Concrete declarations have the same origins on every incoming
        // path. Only generic substitutions and their containers need replay.
        const replay =
          this.carriesAny(edge.type) ||
          (item.replay &&
            !!(edge.type.flags & ts.TypeFlags.Object) &&
            !!((edge.type as ts.ObjectType).objectFlags & ts.ObjectFlags.Instantiated))
        if (!replay) {
          if (visited.has(edge.type)) continue
          visited.add(edge.type)
        }
        if (item.steps.length >= maxDepth) {
          limit = depthLimit
          continue
        }
        queue.push({ type: edge.type, steps: [...item.steps, edge], replay, incidental })
      }
    }
    if (limit) result.push({ steps: [], reason: limit })
    this.trails.set(type, result)
    return result
  }
}
