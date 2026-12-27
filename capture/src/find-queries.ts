import ts from "typescript";

export type Start = {
  /** The call that starts it, and the whole chain of calls behind it. */
  call: ts.CallExpression;
  chain: ts.Expression;
  method: string;
  /** Part of another query, a query on its own, or a query that another statement goes on with. */
  use: "own" | "part" | "continued";
  inTransaction: boolean;
};

const NEXT = new Map<string, RegExp>([
  ["select", /^from$/u],
  ["selectDistinct", /^from$/u],
  ["selectDistinctOn", /^from$/u],
  ["insert", /^(values|select)$/u],
  ["update", /^set$/u],
]);

/** After these a chain is no query any more: it is run, or read as something else. */
const END = new Set(["then", "catch", "finally", "pipe", "prepare", "execute", "toSQL", "getSQL"]);

const DATABASE_NAME =
  /(^|\.)(database|db|tx|trx|transaction|savepoint|executor|connection|client|sql|write|writer|reader|pool|[a-z]*(Db|Database|Tx|Executor))$/u;

const nextName = (node: ts.Node): string | undefined =>
  ts.isPropertyAccessExpression(node.parent) &&
  node.parent.expression === node &&
  ts.isCallExpression(node.parent.parent)
    ? node.parent.name.text
    : undefined;

function starts(call: ts.CallExpression): string | undefined {
  if (ts.isPropertyAccessExpression(call.expression) === false) return undefined;
  const name = call.expression.name.text;
  const receiver = call.expression.expression;
  const next = NEXT.get(name);

  if (next !== undefined) return next.test(nextName(call) ?? "") ? name : undefined;
  const text = receiver.getText();

  if (name === "delete") {
    const [table] = call.arguments;
    const after = nextName(call);

    // `cache.delete(key)` has neither: a DELETE names a table and a database receiver.
    return call.arguments.length === 1 &&
      table !== undefined &&
      (after === "where" || after === "returning" || DATABASE_NAME.test(text))
      ? name
      : undefined;
  }

  if (name === "execute") {
    const [query] = call.arguments;

    return query !== undefined && (DATABASE_NAME.test(text) || /^sql\b/u.test(query.getText()))
      ? name
      : undefined;
  }

  if (name === "findMany" || name === "findFirst")
    return /\.query\.\w+$/u.test(text) ? name : undefined;

  return name === "$count" ? name : undefined;
}

function chainOf(call: ts.CallExpression): ts.CallExpression {
  let chain = call;

  for (
    let next = nextName(chain);
    next !== undefined && END.has(next) === false;
    next = nextName(chain)
  ) {
    const { parent } = chain.parent;

    if (ts.isCallExpression(parent) === false) break;
    chain = parent;
  }

  return chain;
}

/** Whether the code stands in a transaction, as far as this file shows. */
function transacted(call: ts.CallExpression): boolean {
  if (
    ts.isPropertyAccessExpression(call.expression) &&
    /^(tx|trx|transaction|savepoint)$/u.test(call.expression.expression.getText())
  )
    return true;

  for (let node: ts.Node = call; ts.isSourceFile(node) === false; node = node.parent)
    if (
      ts.isFunctionLike(node) &&
      ts.isCallExpression(node.parent) &&
      /(\.transaction|\bwriteTransaction)$/u.test(node.parent.expression.getText())
    )
      return true;

  return false;
}

/** `let query = db.select()...; if (x) query = query.where(...)`. */
function continued(chain: ts.CallExpression): boolean {
  const { parent } = chain;

  if (ts.isVariableDeclaration(parent) === false || ts.isIdentifier(parent.name) === false)
    return false;
  const name = parent.name.text;
  const block = parent.parent.parent.parent;
  let found = false;

  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === name && node !== parent.name) {
      const after = nextName(node);

      if (after !== undefined && END.has(after) === false) found = true;
    }

    ts.forEachChild(node, visit);
  };

  visit(block);

  return found;
}

/** The function that gives this chain back, `() => db.select().from(table)`; whoever calls it can go on with it. */
export function givenBackBy(chain: ts.Node): ts.FunctionLikeDeclaration | undefined {
  const { parent } = chain;

  if (ts.isArrowFunction(parent) && parent.body === chain) return parent;

  if (ts.isReturnStatement(parent) === false) return undefined;

  for (let node: ts.Node = parent; ts.isSourceFile(node) === false; node = node.parent)
    if (ts.isFunctionLike(node)) return "body" in node ? node : undefined;

  return undefined;
}

/** Whether something is done with the query that this call gives, other than running it. */
export function goesOn(call: ts.CallExpression): boolean {
  const next = nextName(call);

  return (next !== undefined && END.has(next) === false) || continued(call);
}

const ownOrContinued = (chain: ts.CallExpression): Start["use"] =>
  continued(chain) ? "continued" : "own";

/** Find ORM/SQL query call chains in an AST node. */
export function queryCallsIn(root: ts.Node): Start[] {
  const out: Start[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const method = starts(node);

      if (method !== undefined) {
        const chain = chainOf(node);

        const last = ts.isPropertyAccessExpression(chain.expression)
          ? chain.expression.name.text
          : "";

        out.push({
          call: node,
          chain,
          method,
          use: last === "as" ? "part" : ownOrContinued(chain),
          inTransaction: transacted(node),
        });
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(root);

  // A query between the brackets of another one is a subquery of it.
  for (const inner of out)
    if (
      out.some(
        (o) =>
          o !== inner &&
          o.chain !== inner.chain &&
          o.chain.pos <= inner.chain.pos &&
          inner.chain.end <= o.chain.end,
      )
    )
      inner.use = "part";

  return out;
}
