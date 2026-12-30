import ts from 'typescript'
import { referenceExpression, type ReferenceNode } from '../compiler/references.js'

/** Classify declarations, not property spellings alone. An SDK field called
 * "prototype" or "propTypes" may be real application data. */
export class ExposurePolicy {
  private readonly checker: ts.TypeChecker
  private readonly platform = new Map<ts.Symbol, boolean>()

  constructor(private readonly program: ts.Program) {
    this.checker = program.getTypeChecker()
  }

  private platformType(symbol?: ts.Symbol): boolean {
    if (!symbol) return false
    const cached = this.platform.get(symbol)
    if (cached !== undefined) return cached
    const value = !!symbol.declarations?.some(d => this.program.isSourceFileDefaultLibrary(d.getSourceFile()))
    this.platform.set(symbol, value)
    return value
  }

  namespace(type: ts.Type): boolean {
    const symbol = type.getSymbol()
    if (!symbol) return false
    // A merged class or function can have a namespace of static helpers.
    // Keep its instance fields and callable signatures in scope.
    return (
      !!(symbol.flags & ts.SymbolFlags.Module) &&
      !(symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Function | ts.SymbolFlags.Interface))
    )
  }

  /** Only the qualifier of a member access. Reading a member is itself a
   * separate reference, even when its containing namespace is incidental. */
  qualifier(node: ReferenceNode, type: ts.Type): boolean {
    if (type.flags & ts.TypeFlags.Any) return false
    let expr = referenceExpression(node)
    while (ts.isParenthesizedExpression(expr.parent) || ts.isNonNullExpression(expr.parent))
      expr = expr.parent
    const parent = expr.parent
    if (
      !(ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) ||
      parent.expression !== expr
    )
      return false
    const symbol = type.getSymbol()
    // Object.keys and Array.from do not use the unrelated overloads of the
    // Object and Array constructors. Keep ordinary data-bearing receivers.
    return (
      this.namespace(type) ||
      (this.platformType(symbol) &&
        (type.getConstructSignatures().length > 0 || type.getCallSignatures().length > 0))
    )
  }

  member(type: ts.Type, prop: ts.Symbol, d?: ts.Declaration): boolean {
    if (prop.flags & ts.SymbolFlags.Prototype) return true
    if (!d) return false
    // Suppress methods reached *through the containing value*. The method
    // itself, callbacks stored in fields, and callable arguments remain in scope.
    if (ts.isMethodDeclaration(d) || ts.isMethodSignature(d)) return true
    // Libraries also add methods as arrow properties in module augmentations.
    // A function field in the original declaration remains a payload callback.
    if (
      ts.isPropertySignature(d) &&
      d.type &&
      ts.isFunctionTypeNode(d.type) &&
      d.getSourceFile().isDeclarationFile &&
      ts.isExternalModule(d.getSourceFile()) &&
      ts.findAncestor(d, parent => ts.isModuleDeclaration(parent) && ts.isStringLiteral(parent.name))
    ) {
      return true
    }
    if (
      ts.isInterfaceDeclaration(d.parent) &&
      this.platformType(this.checker.getSymbolAtLocation(d.parent.name))
    )
      return true
    // A library can augment File/Blob, DOM event targets and other native
    // interfaces via inherited mixins. An application subtype is still data.
    if (this.platformType(type.getSymbol()) && d.getSourceFile().isDeclarationFile) return true
    const name = prop.getName()
    if (name === 'propTypes' || name === 'type' || name === 'props') {
      const react = /(?:^|\/)@types\/react\//.test(d.getSourceFile().fileName.replaceAll('\\', '/'))
      if (react && (name === 'propTypes' || type.getSymbol()?.name === 'Element')) return true
    }
    return false
  }
}
