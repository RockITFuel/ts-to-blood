import ts from "typescript";
import { insideOf, positionOf, type App, type Position } from "./program.ts";

/**
 * Where the source reads the clock by itself. A port gets the time from outside: as a parameter, or as `needs { Clock }`,
 * which the translator writes itself for a pure function that it translates.
 */

export interface ClockRead extends Position {
  /** `Date.now()` */
  readonly call: string;
  /** The function or constant at the top that it stands in. */
  readonly inside: string;
  /** Why it needs no change; undefined when it does. */
  readonly injected: "a parameter default" | "needs { Clock }" | undefined;
}

const isLanguageDate = (app: App, node: ts.Expression) =>
  ts.isIdentifier(node) &&
  node.text === "Date" &&
  app.source.declarationOf(node)?.getSourceFile().isDeclarationFile !== false;

function readsClock(app: App, node: ts.Node): string | undefined {
  if (ts.isNewExpression(node))
    return isLanguageDate(app, node.expression) && (node.arguments?.length ?? 0) === 0
      ? "new Date()"
      : undefined;

  if (ts.isCallExpression(node) === false) return undefined;
  const callee = node.expression;

  if (isLanguageDate(app, callee)) return "Date()";

  return ts.isPropertyAccessExpression(callee) &&
    callee.name.text === "now" &&
    isLanguageDate(app, callee.expression)
    ? "Date.now()"
    : undefined;
}

/** `(now = new Date())`: whoever calls can give the time. */
function isParameterDefault(node: ts.Node): boolean {
  for (let at: ts.Node = node; at.parent !== undefined; at = at.parent) {
    if (ts.isParameter(at.parent) || ts.isBindingElement(at.parent))
      return at.parent.initializer === at;

    if (ts.isBlock(at.parent)) return false;
  }

  return false;
}

/** `translated` holds `file#function` for what the translator takes whole, and so gives a clock. */
export function clockReads(
  app: App,
  file: ts.SourceFile,
  translated: ReadonlySet<string>,
): readonly ClockRead[] {
  const found: ClockRead[] = [];

  const look = (node: ts.Node): void => {
    const call = readsClock(app, node);

    if (call !== undefined) {
      const inside = insideOf(node);
      const isTaken = translated.has(`${app.pathOf(file)}#${inside}`);
      const site = { ...positionOf(app, node), call, inside };

      if (isParameterDefault(node)) found.push({ ...site, injected: "a parameter default" });
      else found.push({ ...site, injected: isTaken ? "needs { Clock }" : undefined });
    }

    ts.forEachChild(node, look);
  };

  look(file);

  return found;
}
