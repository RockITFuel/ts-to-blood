import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { placeAt, placesIn, type Place } from "../capture/src/places.ts";
import { shapeOf } from "../capture/src/shapes.ts";
import { linesOf, type Sent } from "../capture/src/statement.ts";
import type { Finding } from "../cli/check/format.ts";
import { insideOf, positionOf, type App } from "./program.ts";

/**
 * The places of the source that can send a query, held against what a capture at the `pg` driver recorded. A place that no
 * statement came from is not known, and neither is one whose text the source puts together with fewer than two texts seen.
 */

/** The methods whose arguments can be a condition or a list that somebody built before. */
const CLAUSES: ReadonlySet<string> = new Set([
  "where",
  "having",
  "orderBy",
  "limit",
  "offset",
  "set",
]);

/** A value of a clause that is held in a name: what it was given, also when that is added to later. */
function isBuiltElsewhere(app: App, node: ts.Node, depth = 0): boolean {
  const name = ts.isSpreadElement(node) ? node.expression : node;

  if (ts.isIdentifier(name) === false || depth > 4) return false;
  const declared = app.source.declarationOf(name);

  if (declared === undefined) return false;

  // Whoever calls decides what it is.
  if (ts.isParameter(declared)) return true;

  if (ts.isVariableDeclaration(declared) === false || declared.initializer === undefined)
    return false;
  const given = declared.initializer;

  return (
    (ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) === 0 ||
    ts.isArrayLiteralExpression(given) ||
    variesIn(app, given) ||
    isBuiltElsewhere(app, given, depth + 1)
  );
}

/** Parts of a query that change its text from one request to the next. */
function variesIn(app: App, node: ts.Node): boolean {
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    CLAUSES.has(node.expression.name.text) &&
    node.arguments.some((one) => isBuiltElsewhere(app, one))
  )
    return true;

  if (
    ts.isConditionalExpression(node) ||
    ts.isSpreadElement(node) ||
    (ts.isBinaryExpression(node) &&
      [
        ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.QuestionQuestionToken,
      ].includes(node.operatorToken.kind))
  )
    return true;

  return ts.forEachChild(node, (child) => (variesIn(app, child) ? true : undefined)) ?? false;
}

const isText = (node: ts.Expression) =>
  ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);

interface SourcePlace extends Place {
  readonly isPutTogether: boolean;
}

/** `query` and `execute` of a database library, whatever the value is called. */
function isSentByDriver(app: App, node: ts.CallExpression): boolean {
  const callee = node.expression;

  if (ts.isPropertyAccessExpression(callee) === false) return false;

  if (callee.name.text !== "query" && callee.name.text !== "execute") return false;
  const declared = app.source.declarationOf(callee);

  for (let at: ts.Node | undefined = declared; at !== undefined; at = at.parent)
    if (ts.isModuleDeclaration(at) && ts.isStringLiteral(at.name))
      return app.config.database.test(at.name.text);

  const [, name] =
    /.*\/node_modules\/(?:@types\/)?((?:@[^/]+\/)?[^/]+)\//u.exec(
      declared?.getSourceFile().fileName ?? "",
    ) ?? [];

  return name !== undefined && app.config.database.test(name);
}

const importsDatabase = (app: App, file: ts.SourceFile) =>
  ts
    .preProcessFile(file.text)
    .importedFiles.some(({ fileName }) => app.config.database.test(fileName));

export function placesOf(app: App, file: ts.SourceFile): readonly SourcePlace[] {
  const path = app.pathOf(file);
  const found = new Map<string, SourcePlace>();

  const look = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isSentByDriver(app, node)) {
      const { line } = positionOf(app, node);
      const callee = node.expression;
      const at = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
      const site = positionOf(app, at);
      const [text] = node.arguments;

      found.set(`${path}:${line}`, {
        place: `${path}:${line}`,
        sites: [`${path}:${site.line}:${site.column}`],
        method: "raw",
        inside: insideOf(node),
        isPutTogether: text === undefined || isText(text) === false,
      });
    }

    ts.forEachChild(node, look);
  };

  look(file);

  // The builders are only looked for where a database is at hand: `select` is also a word of lists.
  if (importsDatabase(app, file)) {
    const calls = new Map<number, ts.Node>();

    const walk = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const { line } = positionOf(app, node);

        if (calls.has(line) === false) calls.set(line, node);
      }

      ts.forEachChild(node, walk);
    };

    walk(file);

    for (const place of placesIn(path, file.text)) {
      if (found.has(place.place)) continue;
      const call = calls.get(Number(place.place.slice(place.place.lastIndexOf(":") + 1)));
      found.set(place.place, {
        ...place,
        isPutTogether: call !== undefined && variesIn(app, call),
      });
    }
  }

  return [...found.values()];
}

/** The statements of a capture: a `.jsonl` file of the driver, or a folder with such files. */
export function capturedIn(path: string): readonly Sent[] {
  const files = statSync(path).isDirectory()
    ? readdirSync(path, { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => join(path, name))
    : [path];

  return files.flatMap((file) =>
    linesOf(readFileSync(file, "utf8")).filter((line) => line.kind === "sent"),
  );
}

export function sqlFindings(
  places: readonly SourcePlace[],
  sent: readonly Omit<Sent, "kind">[],
  verify: string,
): readonly Finding[] {
  const seen = new Map<SourcePlace, Set<string>>();

  for (const { site, text, parameters } of sent) {
    const place = site === null ? undefined : placeAt(places, site);
    const own = places.find((one) => one === place);

    if (own === undefined) continue;
    seen.set(own, (seen.get(own) ?? new Set()).add(shapeOf(text, parameters).text));
  }

  return places.flatMap((place): readonly Finding[] => {
    const texts = seen.get(place)?.size ?? 0;

    if (texts === 1 && place.isPutTogether === false) return [];

    return [texts === 0 ? notReached(place) : varies()];

    function found(
      code: string,
      kind: "error" | "warning",
      missing: string,
      why: string,
      change: string,
    ): Finding {
      const at = place.place.lastIndexOf(":");

      return {
        kind,
        code,
        layer: "sql",
        about: place.inside,
        file: place.place.slice(0, at),
        line: Number(place.place.slice(at + 1)),
        column: 1,
        missing,
        does: null,
        why,
        change,
        lookAt: null,
        verify,
        needs: [],
        who: null,
      };
    }

    function notReached({ method }: SourcePlace) {
      return found(
        "SQL_NOT_REACHED",
        "error",
        "a captured statement of this place",
        "No statement of a capture came from here, so nothing says what Postgres gets.",
        `Capture a request that gets to this ${method === "raw" ? "query" : method} (capture/README.md) and give it with --capture <file|folder>.`,
      );
    }

    function varies() {
      // With two texts of a query that the source puts together, the conditions were asked; that these are all is not shown.
      return found(
        "SQL_SHAPE_VARIES",
        texts > 1 && place.isPutTogether ? "warning" : "error",
        "a captured text for each form of this query",
        place.isPutTogether
          ? `The source puts this query together, and ${texts} text(s) of it were captured.`
          : `${texts} texts were captured from one query that reads as one text.`,
        "Add a request for each condition that the text depends on.",
      );
    }
  });
}
