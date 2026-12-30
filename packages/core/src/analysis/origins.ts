import { createHash } from 'node:crypto'
import { relative } from 'node:path'
import ts from 'typescript'
import { referenceExpression, type ReferenceNode } from '../compiler/references.js'
import type { SelectedCall } from './calls.js'
import type { Edge } from './graph.js'
import type { Location, Origin } from '../report/types.js'

function typeOf(node: ts.Node | undefined): ts.TypeNode | undefined {
  return node && 'type' in node ? (node.type as ts.TypeNode | undefined) : undefined
}

function nameOf(node: ts.Node) {
  if (ts.isTypeLiteralNode(node) || ts.isSourceFile(node)) return undefined
  const name = (node as ts.NamedDeclaration).name
  return name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : undefined
}

function label(node: ts.Node) {
  const names: string[] = []
  for (let n = node; n && !ts.isSourceFile(n); n = n.parent) {
    if (ts.isTypeReferenceNode(n)) continue
    const name = nameOf(n)
    if (name) names.unshift(name)
    if (
      ts.isVariableDeclaration(n) ||
      ts.isInterfaceDeclaration(n) ||
      ts.isTypeAliasDeclaration(n) ||
      ts.isFunctionDeclaration(n) ||
      ts.isClassDeclaration(n)
    )
      break
  }
  return names.join('.') || 'inferred type'
}

function packageNameAt(site: ts.Node) {
  const source = site.getSourceFile()
  // The innermost installation owns the declaration, including nested npm
  // dependencies and pnpm's store paths. Preserve the scope for scoped names.
  const path = '/' + source.fileName.replaceAll('\\', '/')
  const boundary = '/node_modules/'
  const index = path.lastIndexOf(boundary)
  let specifier: string | undefined
  if (index >= 0) {
    specifier = path.slice(index + boundary.length)
  } else if (!ts.isExternalModule(source)) {
    // A script can provide an ambient package declaration. The same syntax
    // in an external module augments another package from a local file.
    const module = ts.findAncestor(site, n => ts.isModuleDeclaration(n) && ts.isStringLiteral(n.name))
    if (module && ts.isModuleDeclaration(module)) specifier = module.name.text
  }
  if (!specifier || /^[.#/]/.test(specifier) || /[*:]/.test(specifier)) return undefined
  return /^(?:@[^/]+\/)?[^/]+/.exec(specifier)?.[0]
}

const printer = ts.createPrinter({ removeComments: true })

// Identify a branch by its tags, never its position in a union/intersection.
// Record the path to each literal so e.g. ["ok", T] and [T, "ok"] differ.
// Keep non-tag fields out of the identity: adding a new unsafe property
// should not make every other property in that variant look new.
function variantKey(type: ts.TypeNode, print: (node: ts.Node) => string) {
  const tags: string[] = []
  function visit(node: ts.TypeNode, path: (string | number)[], field = false) {
    if (
      ts.isParenthesizedTypeNode(node) ||
      ts.isTypeOperatorNode(node) ||
      ts.isNamedTupleMember(node) ||
      ts.isOptionalTypeNode(node) ||
      ts.isRestTypeNode(node)
    ) {
      visit(node.type, path, field)
    } else if (ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node)) {
      for (const child of node.types) visit(child, [...path, node.kind], field)
    } else if (ts.isLiteralTypeNode(node)) {
      const value = node.literal
      tags.push(JSON.stringify([...path, value.kind, ts.isStringLiteral(value) ? value.text : print(value)]))
    } else if (ts.isTypeLiteralNode(node)) {
      for (const member of node.members) {
        if (!ts.isPropertySignature(member) || !member.type) continue
        visit(member.type, [...path, nameOf(member) ?? print(member.name)], true)
      }
    } else if (ts.isTupleTypeNode(node)) {
      node.elements.forEach((item, i) => visit(item, [...path, i], field))
    } else if (ts.isArrayTypeNode(node)) {
      visit(node.elementType, [...path, '[]'], field)
    } else if (ts.isTypeReferenceNode(node)) {
      const ref = print(node.typeName)
      if (!field || ts.isQualifiedName(node.typeName)) tags.push(JSON.stringify([...path, ref]))
      node.typeArguments?.forEach((arg, i) => visit(arg, [...path, ref, i], field))
    } else if (!field) {
      tags.push(JSON.stringify([...path, print(node)]))
    }
  }
  visit(type, [])
  return tags.sort()
}

// Only use declaration structure here. Snapshot IDs include offsets, which
// would turn an inserted comment into a regression at every site below it.
function originKey(site: ts.Node, file: string, pkg: string | undefined) {
  const source = site.getSourceFile()
  const print = (node: ts.Node) => printer.printNode(ts.EmitHint.Unspecified, node, source)
  // Drop installation prefixes (including pnpm's versioned store). Keep
  // the path within the package so two submodules may export the same name.
  const path = pkg ? ('/' + file).split('/node_modules/').at(-1) : file
  const parts: unknown[] = [pkg, path]
  for (let n = site; !ts.isSourceFile(n); n = n.parent) {
    const parent = n.parent
    const name = (n as ts.NamedDeclaration).name
    const part: unknown[] = [n.kind]
    if (name) part.push(nameOf(n) ?? print(name))
    if (ts.isIdentifier(n) || ts.isStringLiteralLike(n)) part.push(n.text)
    if (ts.isTypeReferenceNode(n)) part.push(print(n.typeName))
    if (
      (ts.isCallExpression(n) || ts.isNewExpression(n)) &&
      (ts.isIdentifier(n.expression) || ts.isPropertyAccessExpression(n.expression))
    ) {
      part.push(print(n.expression))
    }
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) part.push(n.expression.text)
    if (ts.isFunctionLike(n)) {
      // Disambiguate overloads without referring to their declaration order.
      part.push(
        n.typeParameters?.length ?? 0,
        n.parameters.map(p => p.type && variantKey(p.type, print)),
      )
    }
    if (ts.isTupleTypeNode(parent)) part.push(parent.elements.indexOf(n as ts.TypeNode))
    if (ts.isUnionTypeNode(parent) || ts.isIntersectionTypeNode(parent)) {
      part.push(variantKey(n as ts.TypeNode, print))
    }
    if (
      ts.isTypeReferenceNode(parent) ||
      ts.isCallExpression(parent) ||
      ts.isNewExpression(parent) ||
      ts.isJsxOpeningLikeElement(parent)
    ) {
      part.push(parent.typeArguments?.indexOf(n as ts.TypeNode))
    }
    if (ts.isTypeParameterDeclaration(parent)) part.push(parent.default === n ? 'default' : 'constraint')
    parts.push(part)
  }
  // Keep keys compact and avoid embedding signature text in the report.
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export class SourceMap {
  private readonly files = new Map<ts.SourceFile, string>()
  private readonly recorded = new Map<ts.Node, Origin>()
  private readonly symbols = new Map<ts.Symbol, string | null>()

  private readonly checker: ts.TypeChecker

  constructor(
    private program: ts.Program,
    private directory: string,
  ) {
    this.checker = program.getTypeChecker()
  }

  file(source: ts.SourceFile) {
    let file = this.files.get(source)
    if (!file) {
      file = relative(this.directory, source.fileName).replaceAll('\\', '/')
      this.files.set(source, file)
    }
    return file
  }

  location(node: ts.Node): Location {
    const source = node.getSourceFile()
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source))
    return { file: this.file(source), line: line + 1, column: character + 1 }
  }

  resolve(symbol?: ts.Symbol) {
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) return this.checker.getAliasedSymbol(symbol)
    return symbol
  }

  symbol(node: ReferenceNode) {
    let sym = ts.isShorthandPropertyAssignment(node.parent)
      ? this.checker.getShorthandAssignmentValueSymbol(node.parent)
      : this.checker.getSymbolAtLocation(node)
    if (!sym && ts.isStringLiteralLike(node)) {
      const access = referenceExpression(node)
      if (ts.isElementAccessExpression(access)) {
        const receiver = this.checker.getNonNullableType(this.checker.getTypeAtLocation(access.expression))
        sym = this.checker.getPropertyOfType(receiver, node.text)
      }
    }
    return this.resolve(sym)
  }

  symbolId(symbol?: ts.Symbol) {
    if (!symbol) return null
    if (this.symbols.has(symbol)) return this.symbols.get(symbol)!
    const roots = this.checker.getRootSymbols(symbol)
    const original = roots.length === 1 ? roots[0] : symbol
    const d = original.valueDeclaration ?? original.declarations?.[0]
    const id = d ? this.file(d.getSourceFile()) + '#' + d.getStart() + ':' + original.name : null
    this.symbols.set(symbol, id)
    return id
  }

  private source(site: ts.Node): Origin {
    const existing = this.recorded.get(site)
    if (existing) return existing
    const location = this.location(site)
    const packageName = packageNameAt(site)
    const origin: Origin = {
      id: location.file + '#' + site.getStart(),
      ...location,
      key: originKey(site, location.file, packageName),
      label: label(site),
      exact: site.kind === ts.SyntaxKind.AnyKeyword,
      ...(packageName && { packageName }),
    }
    this.recorded.set(site, origin)
    return origin
  }

  /**
   * Interpret a structural path against this use's declaration. In particular
   * Box<any> and another Box<any> may share the same compiler Type instance.
   */
  origin(id: ReferenceNode, symbol: ts.Symbol | undefined, steps: Edge[], selected?: SelectedCall): Origin {
    let site: ts.Node = symbol?.valueDeclaration ?? symbol?.declarations?.[0] ?? id
    let annotation = typeOf(site)
    const argumentsByParameter = new Map<ts.Symbol, ts.TypeNode>()
    const bindCall = ({ call, signature }: SelectedCall) => {
      if (!call.typeArguments?.length && (ts.isJsxOpeningLikeElement(call) || call.arguments?.length)) return
      const decl = signature.getDeclaration()
      // Implicit constructors have no declaration. The result still names
      // the class whose type parameters are instantiated at the new site.
      const owner = ts.isNewExpression(call)
        ? signature.getReturnType().getSymbol()?.declarations?.find(ts.isClassLike)
        : undefined
      const params = decl?.typeParameters ?? owner?.typeParameters
      params?.forEach((param, i) => {
        const parameter = this.checker.getSymbolAtLocation(param.name)
        const value = call.typeArguments?.[i] ?? param.default
        if (parameter && value) argumentsByParameter.set(parameter, value)
      })
    }
    const callOutput = (expression?: ts.Expression) => {
      if (!expression || !(ts.isCallExpression(expression) || ts.isNewExpression(expression))) return
      const signature = this.checker.getResolvedSignature(expression)
      if (signature) bindCall({ call: expression, signature })
      return signature?.getDeclaration()
    }
    if (selected) bindCall(selected)
    const resolveType = (node: ts.TypeNode | undefined): ts.TypeNode | undefined => {
      const seen = new Set<ts.Node>()
      while (node && !seen.has(node)) {
        seen.add(node)
        if (ts.isParenthesizedTypeNode(node)) {
          node = node.type
          continue
        }
        if (!ts.isTypeReferenceNode(node)) break
        const typeSymbol = this.resolve(this.checker.getSymbolAtLocation(node.typeName))
        if (!typeSymbol) break
        const argument = argumentsByParameter.get(typeSymbol)
        if (argument) {
          node = argument
          continue
        }
        const decl = typeSymbol.declarations?.[0]
        if (
          !decl ||
          !(ts.isTypeAliasDeclaration(decl) || ts.isInterfaceDeclaration(decl) || ts.isClassDeclaration(decl))
        )
          break
        const args = node.typeArguments
        decl.typeParameters?.forEach((param, i) => {
          const parameter = this.checker.getSymbolAtLocation(param.name)
          const value = args?.[i] ?? param.default
          if (parameter && value) {
            const valueSym = ts.isTypeReferenceNode(value) && this.checker.getSymbolAtLocation(value.typeName)
            argumentsByParameter.set(parameter, (valueSym && argumentsByParameter.get(valueSym)) || value)
          }
        })
        if (!ts.isTypeAliasDeclaration(decl) || this.program.isSourceFileDefaultLibrary(decl.getSourceFile()))
          break
        node = decl.type
      }
      return node
    }
    // A property reference can inherit its type argument from a receiver.
    // For box.value, bind Box<T> from the declaration of box before reading T.
    const access = referenceExpression(id)
    if (ts.isPropertyAccessExpression(access) || ts.isElementAccessExpression(access)) {
      const owner = this.resolve(this.checker.getSymbolAtLocation(access.expression))
      const declaration = owner?.valueDeclaration ?? owner?.declarations?.[0]
      const initializer =
        declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined
      const receiver = resolveType(typeOf(declaration) ?? callOutput(initializer ?? access.expression)?.type)
      // A union's merged property can point first at a safe declaration.
      // Select the actual any-bearing member and bind its generic arguments
      // before resolving the property. Respect narrowing at the access.
      if (!steps.length && receiver && ts.isUnionTypeNode(receiver)) {
        const narrowed = this.checker.getNonNullableType(this.checker.getTypeAtLocation(access.expression))
        for (const branch of receiver.types) {
          const type = this.checker.getTypeFromTypeNode(branch)
          if (type !== narrowed && !(narrowed.isUnion() && narrowed.types.includes(type))) continue
          const prop = this.checker.getPropertyOfType(type, id.text)
          const member = prop?.valueDeclaration ?? prop?.declarations?.[0]
          if (prop && member && this.checker.getTypeOfSymbol(prop).flags & ts.TypeFlags.Any) {
            resolveType(branch)
            site = member
            annotation = typeOf(member)
            break
          }
        }
      }
      // A mapped index like Record<string, any> has no named symbol for
      // obj.raw. Attribute it to the receiver's value slot, as for obj itself.
      if (site === id && declaration && receiver && ts.isTypeReferenceNode(receiver)) {
        const type = this.checker.getNonNullableType(this.checker.getTypeAtLocation(access.expression))
        if (
          type.aliasSymbol?.name === 'Record' &&
          this.checker.getIndexInfoOfType(type, ts.IndexKind.String)
        ) {
          site = declaration
          annotation = receiver.typeArguments?.[1]
        }
      }
    }
    // When the result is inferred from a call, retain its declared output.
    if (!annotation && ts.isVariableDeclaration(site)) {
      const output = callOutput(site.initializer)
      if (output?.type) {
        site = output
        annotation = output.type
      }
    }
    annotation = resolveType(annotation)
    for (const step of steps) {
      if (
        !step.label &&
        annotation &&
        (ts.isUnionTypeNode(annotation) || ts.isIntersectionTypeNode(annotation))
      ) {
        // Resolve the argument slots of this particular branch, even if the
        // checker normalized the order of its constituents.
        const branch = annotation.types.find(t => this.checker.getTypeFromTypeNode(t) === step.type)
        if (branch) annotation = resolveType(branch)
      } else if (step.declaration) {
        site = step.declaration
        annotation = resolveType(typeOf(site))
      } else if (annotation && step.slot !== undefined) {
        const slot = step.slot
        if (ts.isTypeOperatorNode(annotation)) annotation = annotation.type
        if (ts.isArrayTypeNode(annotation)) annotation = annotation.elementType
        else if (ts.isTupleTypeNode(annotation)) annotation = annotation.elements[slot]
        else if (ts.isTypeReferenceNode(annotation)) annotation = annotation.typeArguments?.[slot]
        if (annotation && (ts.isNamedTupleMember(annotation) || ts.isOptionalTypeNode(annotation))) {
          annotation = annotation.type
        }
        annotation = resolveType(annotation)
      }
    }
    return this.source(annotation?.kind === ts.SyntaxKind.AnyKeyword ? annotation : site)
  }
}
