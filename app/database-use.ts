import ts from "typescript";
import { bare, nameOf, type FunctionNode } from "../permits/reader/syntax.ts";
import { positionOf, type App } from "./program.ts";

/** What the functions of a procedure do with the tables of a Drizzle schema, read from the text and its symbols. */

export interface Table {
  readonly name: string;
  /** Whether it has a unique key beside its primary key. */
  readonly hasUniqueKey: boolean;
}

export interface Write {
  readonly method: "insert" | "update" | "delete";
  readonly table: Table;
  readonly call: ts.CallExpression;
  readonly place: string;
  readonly conflict: "none" | "nothing" | "update";
  /** The objects of `values` and `set`, as far as they are written out. */
  readonly values: readonly ts.ObjectLiteralExpression[];
  /** Whether what is set can differ the second time: it is counted up, or made from a column or a row. */
  readonly isRelative: boolean;
  /** What its `where` compares a column with. */
  readonly wheres: readonly Compared[];
}

export interface Compared {
  readonly column: string;
  readonly value: ts.Expression;
}

/** The `eq(T.column, value)` of a `where` in these calls. */
function comparedIn(calls: readonly ts.CallExpression[]): readonly Compared[] {
  const found: Compared[] = [];

  const look = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && nameOf(node.expression) === "eq") {
      const [column, value] = node.arguments;

      if (column !== undefined && value !== undefined && ts.isPropertyAccessExpression(column))
        found.push({ column: column.name.text, value });
    }

    ts.forEachChild(node, look);
  };

  calls.find((one) => nameOf(one.expression) === "where")?.arguments.forEach(look);

  return found;
}

export interface LookUp {
  readonly table: Table;
  readonly column: string;
  readonly value: ts.Expression;
  readonly from: ts.CallExpression;
  readonly place: string;
}

const placeOf = (app: App, node: ts.Node) => {
  const { file, line } = positionOf(app, node);

  return `${file}:${line}`;
};

/** `export const orders = pgTable("orders", …)`, also with a schema before it. */
export function tableOf(app: App, node: ts.Expression | undefined): Table | undefined {
  if (node === undefined) return undefined;
  const declared = app.source.declarationOf(bare(node));

  if (declared === undefined || ts.isVariableDeclaration(declared) === false) return undefined;
  const made = declared.initializer && bare(declared.initializer);

  if (made === undefined || ts.isCallExpression(made) === false) return undefined;
  const text = made.getText();

  return /(?:[Tt]able)$/u.test(nameOf(made.expression) ?? "")
    ? { name: declared.name.getText(), hasUniqueKey: /\bunique(?:Index)?\s*\(/u.test(text) }
    : undefined;
}

/** The calls of a chain after this one: `.values(..).onConflictDoNothing()`. */
function laterInChain(call: ts.CallExpression): readonly ts.CallExpression[] {
  const found: ts.CallExpression[] = [];

  for (let at: ts.Node = call; ts.isPropertyAccessExpression(at.parent); at = at.parent.parent)
    if (ts.isCallExpression(at.parent.parent)) found.push(at.parent.parent);
    else break;

  return found;
}

const objectsIn = (node: ts.Node): readonly ts.ObjectLiteralExpression[] => {
  if (ts.isObjectLiteralExpression(node)) return [node];
  const found: ts.ObjectLiteralExpression[] = [];

  ts.forEachChild(node, (child) => {
    found.push(...objectsIn(child));
  });

  return found;
};

/** `excluded.qty` in a sum, `qty: row.qty + 1`, or SQL that reads a column: a second run gives another row. */
function isCounting(node: ts.Node): boolean {
  if (ts.isTaggedTemplateExpression(node)) return /[-+*/]|\|\|/u.test(node.template.getText());

  if (
    ts.isBinaryExpression(node) &&
    [ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken].includes(node.operatorToken.kind)
  )
    return true;

  return ts.forEachChild(node, (child) => (isCounting(child) ? true : undefined)) ?? false;
}

function conflictOf(called: ReadonlyMap<string | undefined, ts.CallExpression>): Write["conflict"] {
  if (called.has("onConflictDoNothing")) return "nothing";

  return called.has("onConflictDoUpdate") ? "update" : "none";
}

export interface Writes {
  readonly writes: readonly Write[];
  /** A write to a table that is held in a value: nothing can be said of it. */
  readonly hasUnknownTable: boolean;
}

export function writesIn(app: App, functions: readonly FunctionNode[]): Writes {
  let hasUnknownTable = false;
  const found = new Map<ts.CallExpression, Write>();

  const look = (node: ts.Node): void => {
    ts.forEachChild(node, look);

    if (ts.isCallExpression(node) === false) return;
    const method = nameOf(node.expression);

    if (method !== "insert" && method !== "update" && method !== "delete") return;
    const table = tableOf(app, node.arguments[0]);

    const later = laterInChain(node);
    const called = new Map(later.map((one) => [nameOf(one.expression), one]));

    if (table === undefined) {
      // `set.delete(key)` is a list; a chain that goes on as a query is a table that nobody can name.
      if (["values", "set", "where", "returning"].some((one) => called.has(one)))
        hasUnknownTable = true;

      return;
    }

    const sets = [called.get("values"), called.get("set"), called.get("onConflictDoUpdate")];
    const values = sets.flatMap((one) => one?.arguments.flatMap(objectsIn) ?? []);
    const changed = [called.get("set"), called.get("onConflictDoUpdate")];

    found.set(node, {
      method,
      table,
      call: node,
      place: placeOf(app, node),
      conflict: conflictOf(called),
      values,
      isRelative: changed.some((one) => one?.arguments.some(isCounting) === true),
      wheres: comparedIn(later),
    });
  };

  for (const { body } of functions) if (body !== undefined) look(body);

  return { writes: [...found.values()], hasUnknownTable };
}

/** `select(..).from(T).where(eq(T.column, value))` */
export function lookUpsIn(app: App, node: ts.Node): readonly LookUp[] {
  const found: LookUp[] = [];

  const look = (at: ts.Node): void => {
    ts.forEachChild(at, look);

    if (ts.isCallExpression(at) === false || nameOf(at.expression) !== "from") return;
    const table = tableOf(app, at.arguments[0]);

    if (table === undefined) return;

    for (const { column, value } of comparedIn(laterInChain(at)))
      found.push({ table, column, value, from: at, place: placeOf(app, at) });
  };

  look(node);

  return found;
}

const WRITES_BY_TEXT = /^\s*(?:insert\s+into|update\s+\S+\s+set|delete\s+from)\b/iu;

/** SQL text that writes, sent by hand, as a text or a `sql` tag: nothing here can say what it does the second time. */
export function hasRawWrite(functions: readonly FunctionNode[]): boolean {
  const look = (node: ts.Node): boolean =>
    (ts.isStringLiteralLike(node) && WRITES_BY_TEXT.test(node.text)) ||
    (ts.isTaggedTemplateExpression(node) &&
      WRITES_BY_TEXT.test(node.template.getText().slice(1))) ||
    (ts.forEachChild(node, (child) => (look(child) ? true : undefined)) ?? false);

  return functions.some(({ body }) => body !== undefined && look(body));
}
