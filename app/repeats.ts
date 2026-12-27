import ts from "typescript";
import { bare, nameOf, type FunctionNode } from "../permits/reader/syntax.ts";
import { reachedFrom } from "./calls.ts";
import { hasRawWrite, lookUpsIn, writesIn, type LookUp, type Write } from "./database-use.ts";
import type { App } from "./program.ts";
import { InputTaint, type Fields } from "./taint.ts";

/**
 * What happens when the same request comes twice, so that a port keeps it: in Blood a request that may count once is
 * `permit.once` with `keep`. Every answer but "not known" needs its proof in the source; a field that is named `requestId`
 * proves nothing by itself.
 */

export type Repeats =
  | { readonly kind: "writes nothing" }
  | {
      readonly kind: "booked once";
      readonly by: string;
      readonly at: string;
      /** The field can be left out, and then this does not hold. */
      readonly isOptional: boolean;
    }
  | { readonly kind: "second time refused"; readonly at: string }
  | { readonly kind: "writes the same row again"; readonly at: string }
  | { readonly kind: "booked twice"; readonly at: string }
  | { readonly kind: "not known"; readonly why: string };

export const repeatsWords = (repeats: Repeats): string => {
  if (repeats.kind === "booked once")
    return `booked once, by ${repeats.by} (${repeats.at})${repeats.isOptional ? `; only when ${repeats.by} is given` : ""}; in Blood: permit.once + keep`;

  if (repeats.kind === "not known") return `not known: ${repeats.why}`;

  return repeats.kind === "writes nothing" ? repeats.kind : `${repeats.kind} (${repeats.at})`;
};

/** Where the app keeps what happened; a second line of a history books nothing twice. */
const TRAILS = /audit|history|trail|activity|(?:^|[a-z])log$/iu;

/** A branch that leaves: `refuses` by an error, else by going back without one. */
interface Leaves {
  readonly condition: ts.Expression;
  readonly isRefusal: boolean;
  /** It refuses every time it is taken, not only further down on another condition. */
  readonly isSure: boolean;
}

const returns = (node: ts.Node): boolean =>
  ts.isReturnStatement(node) ||
  (ts.isBlock(node) && node.statements.some((one) => ts.isReturnStatement(one)));

function leavesIn(app: App, functions: readonly FunctionNode[]): readonly Leaves[] {
  const fails = new Set(app.config.procedures.fails ?? []);
  const found: Leaves[] = [];

  const isRefusal = (node: ts.Node): boolean =>
    ts.isThrowStatement(node) ||
    (ts.isCallExpression(node) && fails.has(nameOf(node.expression) ?? "")) ||
    (ts.isYieldExpression(node) &&
      node.expression !== undefined &&
      ts.isNewExpression(node.expression)) ||
    (ts.forEachChild(node, (child) => (isRefusal(child) ? true : undefined)) ?? false);

  const look = (node: ts.Node): void => {
    if (ts.isIfStatement(node)) {
      const then = node.thenStatement;
      const direct = ts.isBlock(then) ? then.statements : [then];

      const isSure = direct.some(
        (one) =>
          ts.isIfStatement(one) === false && ts.isTryStatement(one) === false && isRefusal(one),
      );

      if (isRefusal(then)) found.push({ condition: node.expression, isRefusal: true, isSure });
      else if (returns(then))
        found.push({ condition: node.expression, isRefusal: false, isSure: false });
    }

    ts.forEachChild(node, look);
  };

  for (const { body } of functions) if (body !== undefined) look(body);

  return found;
}

const PRESENCE_CALLS = /^(?:isPresent|isDefined)$/u;

const ABSENCE_CALLS = /^(?:isMissing|isEmpty\w*|isNullish|isUndefined)$/u;

const NOTHING = /^(?:undefined|null|false|0)$/u;

const EQUALS = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken]);

const DIFFERS = new Set([
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

/**
 * What a condition asks about a row, when it asks nothing else: `row && row.owner !== me` refuses only some second
 * requests, so it says neither.
 */
function askedOf(condition: ts.Expression): "present" | "absent" | undefined {
  const node = bare(condition);

  if (ts.isAwaitExpression(node)) return askedOf(node.expression);

  if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) return "present";

  if (ts.isPrefixUnaryExpression(node))
    return node.operator === ts.SyntaxKind.ExclamationToken && askedOf(node.operand) === "present"
      ? "absent"
      : undefined;

  if (ts.isCallExpression(node)) {
    const name = nameOf(node.expression) ?? "";

    if (ABSENCE_CALLS.test(name)) return "absent";

    // A function of the app that answers whether it was done, such as `alreadyBooked(..)`.
    return PRESENCE_CALLS.test(name) || ts.isIdentifier(node.expression) ? "present" : undefined;
  }

  if (ts.isBinaryExpression(node) && NOTHING.test(node.right.getText())) {
    if (EQUALS.has(node.operatorToken.kind)) return "absent";

    return DIFFERS.has(node.operatorToken.kind) ? "present" : undefined;
  }

  return undefined;
}

/** Whether a write runs every time its function does: in no branch. */
function isAlwaysRun(node: ts.Node): boolean {
  for (let at: ts.Node = node; at.parent !== undefined; at = at.parent) {
    if (ts.isFunctionLike(at)) return true;

    if (ts.isIfStatement(at.parent) || ts.isConditionalExpression(at.parent)) return false;

    if (ts.isCaseClause(at.parent) || ts.isDefaultClause(at.parent)) return false;
  }

  return true;
}

/** The look-ups that a condition hangs on: its own, those of a function it calls, and those behind a name in it. */
function behind(app: App, node: ts.Node, seen = new Set<ts.Node>()): readonly LookUp[] {
  if (seen.has(node)) return [];
  seen.add(node);
  const found = [...lookUpsIn(app, node)];

  const look = (at: ts.Node): void => {
    if (ts.isIdentifier(at)) {
      const declared = app.source.declarationOf(at);
      const called = app.source.functionOf(declared);

      if (called?.body !== undefined) found.push(...behind(app, called.body, seen));
      else if (declared !== undefined) {
        // `const [row] = await …`
        let from: ts.Node = declared;

        while (ts.isBindingElement(from)) from = from.parent.parent;

        if (ts.isVariableDeclaration(from) && from.initializer !== undefined)
          found.push(...behind(app, from.initializer, seen));
      }
    }

    ts.forEachChild(at, look);
  };

  look(node);

  return found;
}

const union = (all: readonly Fields[]): Fields => new Set(all.flatMap((one) => [...one]));

/** The fields of the input that the id of a new row of a table is made from. */
function keyOf(
  app: App,
  taint: InputTaint,
  write: Write,
  assigned: readonly ts.Expression[],
): Fields {
  const written = write.values.flatMap((object) =>
    object.properties.flatMap((property): readonly ts.Node[] => {
      if (property.name?.getText() !== "id") return [];

      if (ts.isPropertyAssignment(property)) return [property.initializer];

      return ts.isShorthandPropertyAssignment(property) ? [property.name] : [];
    }),
  );

  // `draft.id = requestMovementId(..)` before the insert, when the insert takes its id from a value.
  const reachesId = written.some((one) => /\.id\b/u.test(one.getText()));

  return union(
    [...written, ...(reachesId ? assigned : [])].map((one) => writtenFields(taint, one)),
  );
}

/**
 * The fields that a value is made from and names: `requestId` of `movementId(requestId, 0)`. A field that only came along
 * with an object, or that was hashed on the way, is no key that somebody can rely on.
 */
function writtenFields(taint: InputTaint, value: ts.Node): Fields {
  const names = new Set<string>();

  const look = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) names.add(node.text);
    ts.forEachChild(node, look);
  };

  look(value);

  return new Set([...taint.of(value)].filter((field) => names.has(field)));
}

/** A new row without a conflict rule is only kept from coming twice when its id holds the field. */
const isKeyedBy = (keys: ReadonlyMap<Write, readonly string[]>, field: string): boolean =>
  [...keys].every(([write, own]) => write.conflict !== "none" || own.includes(field));

function assignedIds(functions: readonly FunctionNode[]): readonly ts.Expression[] {
  const found: ts.Expression[] = [];

  const look = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === "id"
    )
      found.push(node.right);

    ts.forEachChild(node, look);
  };

  for (const { body } of functions) if (body !== undefined) look(body);

  return found;
}

/** `requestId === undefined` or `!== undefined` somewhere: the code goes on without it. */
const isLeftOut = (functions: readonly FunctionNode[], field: string): boolean =>
  functions.some(({ body }) =>
    new RegExp(`\\b${field}\\s*[!=]==?\\s*undefined|${field}\\s*\\?\\?`, "u").test(
      body?.getText() ?? "",
    ),
  );

/** `call` is the call that takes the handler of a procedure. */
export function repeatsOf(app: App, call: ts.CallExpression): Repeats {
  const handler = app.source.functionOf(call.arguments[0]);

  if (handler === undefined) return { kind: "not known", why: "its handler cannot be read" };
  const guards = app.config.permits.guards.map(({ file }) => file);

  // What a guard reads and refuses is about who asks, and is the same the second time.
  const functions = reachedFrom(app, [
    ...app.source.stepsOf(call.expression),
    ...call.arguments,
  ]).filter((one) => guards.some((file) => one.getSourceFile().fileName.endsWith(file)) === false);

  const all = writesIn(app, functions);
  const writes = all.writes.filter(({ table }) => TRAILS.test(table.name) === false);

  if (hasRawWrite(functions)) return { kind: "not known", why: "it writes by SQL text" };

  if (all.hasUnknownTable)
    return { kind: "not known", why: "it writes to a table that is held in a value" };

  if (writes.length === 0) return { kind: "writes nothing" };

  const taint = new InputTaint(app, handler, functions);
  const tenants = new Set(app.config.permits.tenantKeys);
  const assigned = assignedIds(functions);

  const named = (fields: Fields) =>
    [...fields].filter((one) => tenants.has(one) === false && one !== "*");

  const inserts = writes.filter((one) => one.method === "insert");

  const keys = new Map(
    inserts.map((write) => [write, named(keyOf(app, taint, write, assigned))] as const),
  );

  const leaves = leavesIn(app, functions).map(({ condition, isRefusal, isSure }) => ({
    isRefusal,
    isSure,
    lookUps: behind(app, condition),
    asks: askedOf(condition),
  }));

  // A row that the first request made or took away is what the second one runs into.
  for (const { isRefusal, isSure, lookUps, asks } of leaves)
    for (const lookUp of lookUps) {
      if (lookUp.column !== "id") continue;
      const fields = named(writtenFields(taint, lookUp.value));

      const made = inserts.find(
        (write) =>
          write.table.name === lookUp.table.name &&
          keys.get(write)?.some((one) => fields.includes(one)) === true,
      );

      const by = made && keys.get(made)?.find((one) => fields.includes(one));

      if (by !== undefined && asks === "present" && isKeyedBy(keys, by)) {
        if (isRefusal && isSure === false) continue;

        return isRefusal
          ? { kind: "second time refused", at: lookUp.place }
          : { kind: "booked once", by, at: lookUp.place, isOptional: isLeftOut(functions, by) };
      }

      // Only a delete of the row that was looked up leaves nothing for the second request to find.
      const isDeleted = writes.some(
        (write) =>
          write.method === "delete" &&
          isAlwaysRun(write.call) &&
          write.table.name === lookUp.table.name &&
          write.wheres.some(
            ({ column, value }) =>
              column === "id" &&
              named(writtenFields(taint, value)).some((one) => fields.includes(one)),
          ),
      );

      if (isDeleted && asks === "absent" && isSure && fields.length > 0)
        return { kind: "second time refused", at: lookUp.place };
    }

  const [first] = writes;

  if (first === undefined) return { kind: "writes nothing" };

  if (inserts.length === writes.length && writes.every((one) => one.conflict === "nothing")) {
    const by = inserts.map((write) => keys.get(write)?.[0]);

    if (by.every((one) => one !== undefined && one === by[0]) && by[0] !== undefined)
      return {
        kind: "booked once",
        by: by[0],
        at: first.place,
        isOptional: isLeftOut(functions, by[0]),
      };
  }

  // A refusal that hangs on what is stored can turn the second request away, or not.
  const isStateful = leaves.some(
    ({ isRefusal, lookUps, asks }) => isRefusal && lookUps.length > 0 && asks !== "absent",
  );

  const isSame = writes.every(
    (one) =>
      one.isRelative === false &&
      (one.method === "update" || (one.method === "insert" && one.conflict === "update")),
  );

  if (isSame && isStateful === false) return { kind: "writes the same row again", at: first.place };

  const fresh = inserts.find(
    (write) =>
      write.conflict === "none" &&
      write.table.hasUniqueKey === false &&
      keys.get(write)?.length === 0,
  );

  const dependsOnRows = leaves.some(({ lookUps }) => lookUps.length > 0);

  if (fresh !== undefined && dependsOnRows === false)
    return { kind: "booked twice", at: fresh.place };

  return {
    kind: "not known",
    why:
      fresh === undefined
        ? "no look-up, conflict rule or new row decides it"
        : "a branch hangs on what is stored",
  };
}
