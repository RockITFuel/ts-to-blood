import ts from "typescript";
import { queryCallsIn } from "./find-queries.ts";

/** Where the source can send a query, read from its text: what a capture has to be held against. */
export interface Place {
  /** `path:line` of the start of the query, as `sql/` names it. */
  readonly place: string;
  /** `path:line:column` of its first method, as a stack names it. */
  readonly sites: readonly string[];
  readonly method: string;
  /** The nearest function or procedure with a name. */
  readonly inside: string;
}

const RAW = /(?:pool|client|connection|conn|pg)$/iu;

const isRaw = (node: ts.CallExpression): boolean =>
  ts.isPropertyAccessExpression(node.expression) &&
  node.expression.name.text === "query" &&
  RAW.test(node.expression.expression.getText());

/** Every call of a chain that can be the first one that the stack shows, `with` before `select`. */
function callsOf(call: ts.CallExpression): readonly ts.CallExpression[] {
  const { expression } = call;
  const inner = ts.isPropertyAccessExpression(expression) ? expression.expression : undefined;

  return inner !== undefined && ts.isCallExpression(inner) ? [call, ...callsOf(inner)] : [call];
}

/** `exists(database.select(..))` and `inArray(id, database.select(..))`: a condition of another query. */
const isAsked = (chain: ts.Expression) =>
  ts.isCallExpression(chain.parent) &&
  chain.parent.expression !== chain &&
  /^(?:exists|notExists|inArray|notInArray|eq|ne)$/u.test(chain.parent.expression.getText());

function insideOf(node: ts.Node): string {
  for (let at: ts.Node | undefined = node.parent; at !== undefined; at = at.parent) {
    if (ts.isFunctionDeclaration(at) && at.name !== undefined) return at.name.text;

    if (ts.isMethodDeclaration(at)) return at.name.getText();

    if (
      (ts.isVariableDeclaration(at) || ts.isPropertyAssignment(at)) &&
      ts.isIdentifier(at.name) &&
      at.initializer !== undefined &&
      (ts.isFunctionLike(at.initializer) || ts.isCallExpression(at.initializer)) &&
      ts.isBlock(at.parent) === false &&
      ts.isVariableDeclarationList(at.parent) === false
    )
      return at.name.text;

    if (
      ts.isVariableDeclaration(at) &&
      at.initializer !== undefined &&
      ts.isFunctionLike(at.initializer)
    )
      return at.name.getText();
  }

  return "";
}

export function placesIn(file: string, text: string): readonly Place[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

  const placeOf = (call: ts.CallExpression, method: string): Place => {
    const { line } = source.getLineAndCharacterOfPosition(call.getStart(source));

    const sites = callsOf(call).map(({ expression }) => {
      const name = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
      const at = source.getLineAndCharacterOfPosition(name.getStart(source));

      return `${file}:${at.line + 1}:${at.character + 1}`;
    });

    return { place: `${file}:${line + 1}`, sites, method, inside: insideOf(call) };
  };

  const raw: Place[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isRaw(node)) raw.push(placeOf(node, "raw"));
    ts.forEachChild(node, visit);
  };

  visit(source);

  // A query inside another one is a part of its text, and is never sent by itself.
  const built = queryCallsIn(source).flatMap(({ call, chain, method, use }) =>
    use === "part" || isAsked(chain) ? [] : [placeOf(call, method)],
  );

  return [...built, ...raw].toSorted((one, other) => lineOf(one.place) - lineOf(other.place));
}

const lineOf = (place: string) => Number(place.slice(place.lastIndexOf(":") + 1));

/** The place that a site of the stack belongs to; its column can be off by the dot before the name. */
export function placeAt(places: readonly Place[], site: string): Place | undefined {
  const exact = places.find(({ sites }) => sites.includes(site));

  if (exact !== undefined) return exact;
  const line = site.slice(0, site.lastIndexOf(":"));

  return places.find(({ sites }) =>
    sites.some((one) => one.slice(0, one.lastIndexOf(":")) === line),
  );
}
