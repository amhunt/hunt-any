import ts from 'typescript'
import { referenceExpression, referenceType, type ReferenceNode } from '../compiler/references.js'
import type { Edge } from './graph.js'

export interface SelectedCall {
  signature: ts.Signature
  call: ts.CallExpression | ts.NewExpression | ts.JsxOpeningLikeElement
}

/** Resolve only the member being invoked. In obj.fn(x), obj and x
 * are separate value references and retain their own full types. */
export function selectedCall(checker: ts.TypeChecker, node: ReferenceNode): SelectedCall | undefined {
  let expression = referenceExpression(node)
  // These wrappers preserve the callable's identity. A type assertion can
  // replace the signature entirely, so stop at an assertion boundary.
  while (
    ts.isParenthesizedExpression(expression.parent) ||
    ts.isNonNullExpression(expression.parent) ||
    ts.isSatisfiesExpression(expression.parent) ||
    ts.isExpressionWithTypeArguments(expression.parent)
  ) {
    expression = expression.parent
  }
  const call = expression.parent
  if (ts.isJsxOpeningLikeElement(call)) {
    if (call.tagName !== expression) return
  } else if (!(ts.isCallExpression(call) || ts.isNewExpression(call)) || call.expression !== expression)
    return
  // An untyped call gets a synthetic () => any. Keep the original direct any
  // (or compiler error type) on the identifier instead of inventing a path.
  if (referenceType(checker, node).flags & ts.TypeFlags.Any) return
  const signature = checker.getResolvedSignature(call)
  if (!signature) return
  // A valid implicit constructor can have no declaration. Distinguish it
  // from a recovery signature for a non-callable expression.
  if (!signature.getDeclaration()) {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(expression))
    const kind = ts.isNewExpression(call) ? ts.SignatureKind.Construct : ts.SignatureKind.Call
    if (!checker.getSignaturesOfType(type, kind).length) return
  }
  return { signature, call }
}

/** The symbols on a resolved signature carry this call's substitutions.
 * Its original declaration supplies source positions only. */
export function signatureEdges(
  checker: ts.TypeChecker,
  signature: ts.Signature,
  isBuiltin: (d: ts.Declaration) => boolean,
): Edge[] {
  const edges: Edge[] = []
  const declaration = signature.getDeclaration()
  // Ignore incidental library parameters (Array.map's thisArg, for example)
  // while preserving concrete library results such as JSON.parse's any.
  if (!declaration || !isBuiltin(declaration)) {
    const params = signature.getParameters()
    for (const param of signature.thisParameter ? [signature.thisParameter, ...params] : params) {
      edges.push({
        label: 'parameter ' + param.getName(),
        type: checker.getTypeOfSymbol(param),
        declaration: param.valueDeclaration ?? param.declarations?.[0],
      })
    }
  }
  edges.push({ label: 'return', type: signature.getReturnType(), declaration })
  return edges
}
