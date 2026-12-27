import ts from "typescript";

/** Plain questions about the syntax tree, without a word about rights. */

export type FunctionNode =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration;

export const DEEPEST = 12;

export const MOST_TEXT = 120;

export const isFunctionNode = (node: ts.Node): node is FunctionNode =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node);

export function bare(node: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAwaitExpression(node)
  )
    return bare(node.expression);

  return ts.isYieldExpression(node) && node.expression !== undefined ? bare(node.expression) : node;
}

export const oneLine = (node: ts.Node) =>
  node.getText().replaceAll(/\s+/gu, " ").slice(0, MOST_TEXT);

export const nameOf = (callee: ts.Expression): string | undefined => {
  const plain = bare(callee);

  if (ts.isIdentifier(plain)) return plain.text;

  return ts.isPropertyAccessExpression(plain) ? plain.name.text : undefined;
};

export const keyOf = (name: ts.PropertyName): string | undefined =>
  ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : undefined;

/** `fn` of `Effect.fn("name")(function* () {…})` and of `fn(function* () {…})`. */
export function wrapperOf(call: ts.CallExpression): string | undefined {
  const callee = bare(call.expression);

  return ts.isCallExpression(callee) ? nameOf(callee.expression) : nameOf(callee);
}

export const keyOfBinding = (element: ts.BindingElement): string =>
  ts.isIdentifier(element.name) ? element.name.text : (element.propertyName?.getText() ?? "?");

/** The one expression that a small function gives back. */
export function onlyAnswerOf({ body }: FunctionNode): ts.Expression | undefined {
  if (body === undefined) return undefined;

  if (ts.isBlock(body) === false) return body;
  const answers: ts.Expression[] = [];
  let isPlain = true;

  const look = (node: ts.Node): void => {
    if (isFunctionNode(node)) return;

    if (ts.isReturnStatement(node)) {
      if (node.expression === undefined) isPlain = false;
      else answers.push(node.expression);
    }

    ts.forEachChild(node, look);
  };

  look(body);

  return isPlain && answers.length === 1 ? answers[0] : undefined;
}
