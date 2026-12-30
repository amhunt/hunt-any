import ts from 'typescript'

/**
 * Recognize the homomorphic DeepPartial pattern by its declaration, never by
 * the alias name. Mapping the same keys to optional versions of themselves
 * again cannot introduce a new any. Unrecognized transforms keep the normal
 * traversal limits (e.g. a conditional that replaces a value with any).
 */
function onlyMakesOptional(alias: ts.Symbol): boolean {
  const decl = alias.declarations?.[0]
  if (
    !decl ||
    !ts.isTypeAliasDeclaration(decl) ||
    decl.typeParameters?.length !== 1 ||
    !ts.isMappedTypeNode(decl.type)
  )
    return false
  const mapped = decl.type
  const keys = mapped.typeParameter.constraint
  const input = decl.typeParameters[0].name.text
  const key = mapped.typeParameter.name.text
  const ref = (t: ts.TypeNode, name: string) =>
    ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) && t.typeName.text === name && !t.typeArguments
  if (
    mapped.nameType ||
    !mapped.type ||
    mapped.questionToken?.kind !== ts.SyntaxKind.QuestionToken ||
    !keys ||
    !ts.isTypeOperatorNode(keys) ||
    keys.operator !== ts.SyntaxKind.KeyOfKeyword ||
    !ref(keys.type, input)
  )
    return false

  const field = (t: ts.TypeNode) =>
    ts.isIndexedAccessTypeNode(t) && ref(t.objectType, input) && ref(t.indexType, key)
  const recur = (t: ts.TypeNode, matches: (child: ts.TypeNode) => boolean) =>
    ts.isTypeReferenceNode(t) &&
    ts.isIdentifier(t.typeName) &&
    t.typeName.text === decl.name.text &&
    t.typeArguments?.length === 1 &&
    matches(t.typeArguments[0])
  let value = mapped.type
  // Optional array branch: T[K] extends (infer U)[] ? DeepPartial<U>[] : ...
  if (ts.isConditionalTypeNode(value) && ts.isArrayTypeNode(value.extendsType)) {
    let element = value.extendsType.elementType
    if (ts.isParenthesizedTypeNode(element)) element = element.type
    if (!ts.isInferTypeNode(element) || element.typeParameter.constraint || !field(value.checkType))
      return false
    const item = element.typeParameter.name.text
    if (!ts.isArrayTypeNode(value.trueType) || !recur(value.trueType.elementType, t => ref(t, item)))
      return false
    value = value.falseType
  }
  if (recur(value, field)) return true
  if (
    !ts.isConditionalTypeNode(value) ||
    !field(value.checkType) ||
    !recur(value.trueType, field) ||
    !field(value.falseType)
  )
    return false
  const condition = value.extendsType
  return (
    condition.kind === ts.SyntaxKind.ObjectKeyword ||
    (ts.isUnionTypeNode(condition) &&
      condition.types.length === 2 &&
      condition.types.some(t => t.kind === ts.SyntaxKind.ObjectKeyword) &&
      condition.types.some(t => t.kind === ts.SyntaxKind.UndefinedKeyword))
  )
}

export class PartialTypes {
  private readonly recognized = new Map<ts.Symbol, boolean>()

  /** Close repeated optional wrappers without merging distinct payloads. */
  canonical(type: ts.Type): ts.Type {
    const alias = type.aliasSymbol
    if (!alias || type.aliasTypeArguments?.[0]?.aliasSymbol !== alias) return type
    if (!this.recognized.has(alias)) this.recognized.set(alias, onlyMakesOptional(alias))
    if (!this.recognized.get(alias)) return type
    const seen = new Set<ts.Type>()
    while (type.aliasTypeArguments?.[0]?.aliasSymbol === alias && !seen.has(type)) {
      seen.add(type)
      type = type.aliasTypeArguments[0]
    }
    return type
  }
}
