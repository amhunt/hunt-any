import ts from 'typescript'

/** A literal bracket member has the same role as the name in obj.member.
 * Keep the original token so diagnostics and queries use its exact span. */
export type ReferenceNode = ts.Identifier | ts.StringLiteralLike

export function referenceExpression(node: ReferenceNode): ts.Expression {
  if (ts.isIdentifier(node)) {
    return ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node
  }
  let key: ts.Expression = node
  while (
    ts.isParenthesizedExpression(key.parent) ||
    ts.isAsExpression(key.parent) ||
    ts.isTypeAssertionExpression(key.parent) ||
    ts.isSatisfiesExpression(key.parent) ||
    ts.isNonNullExpression(key.parent)
  ) {
    key = key.parent
  }
  return ts.isElementAccessExpression(key.parent) && key.parent.argumentExpression === key ? key.parent : node
}

export function referenceType(checker: ts.TypeChecker, node: ReferenceNode): ts.Type {
  // The literal token alone has type "member", even if obj["member"] is any.
  return checker.getTypeAtLocation(ts.isIdentifier(node) ? node : referenceExpression(node))
}

/** Collect value uses in source order. The checker resolves each use separately. */
export function collectReferences(sourceFile: ts.SourceFile): ReferenceNode[] {
  const references: ReferenceNode[] = []

  function visit(parent: ts.Node): void {
    ts.forEachChild(parent, child => {
      if (ts.isIdentifier(child)) {
        if (isReference(child, parent)) references.push(child)
      } else if (ts.isStringLiteralLike(child)) {
        if (ts.isElementAccessExpression(referenceExpression(child))) references.push(child)
      } else if (!skipSubtree(child)) {
        visit(child)
      }
    })
  }

  if (!sourceFile.isDeclarationFile) visit(sourceFile)
  return references
}

function skipSubtree(node: ts.Node): boolean {
  // Both `fn<T>` and `class C extends Base<T>` have a value expression inside
  // a TypeNode. Their type arguments are still skipped on the next visit.
  if (ts.isTypeNode(node)) return !ts.isExpressionWithTypeArguments(node)
  if (ts.isHeritageClause(node)) return node.token === ts.SyntaxKind.ImplementsKeyword
  if (
    ts.canHaveModifiers(node) &&
    ts
      .getModifiers(node)
      ?.some(
        modifier =>
          modifier.kind === ts.SyntaxKind.DeclareKeyword ||
          (modifier.kind === ts.SyntaxKind.AbstractKeyword && !ts.isClassLike(node)),
      )
  )
    return true

  return (
    ts.isTypeAliasDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeParameterDeclaration(node) ||
    ts.isImportDeclaration(node) ||
    ts.isImportEqualsDeclaration(node) ||
    ts.isExportDeclaration(node) ||
    ts.isNamespaceExportDeclaration(node) ||
    ts.isJsxClosingElement(node) ||
    ts.isJsxNamespacedName(node)
  )
}

function isReference(id: ts.Identifier, parent: ts.Node): boolean {
  if (!id.text) return false // Missing token in an incomplete file.
  if (ts.isJsxOpeningLikeElement(parent)) {
    // JSX's lowercase and hyphen rules apply only to simple tag names.
    return !/^[a-z]|-/.test(id.text)
  }
  if (ts.isBindingElement(parent) && parent.propertyName === id) return false
  if ('label' in parent && parent.label === id) return false
  if ('name' in parent && parent.name === id) {
    // Member reads/writes and shorthand properties use the value. Bindings,
    // literal keys, JSX attribute names and the names in meta properties don't.
    return ts.isPropertyAccessExpression(parent) || ts.isShorthandPropertyAssignment(parent)
  }
  return true
}
