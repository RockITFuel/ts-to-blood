import { writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Node } from "typescript/ast";
import {
  isCallExpression,
  isIdentifier,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isVariableDeclaration,
} from "typescript/ast/is";
import { API, SignatureKind, type Checker } from "typescript/sync";
import { ReturnedTypes, type JsonSchema } from "./returned.ts";
import { WiderValues } from "./wider.ts";

/**
 * The return type of every handler as a JSON Schema: `node standard/returned-types.ts --source
 * <folder> --only <text in the path> --to <file>`. The folder has the `tsconfig.json`. It runs in
 * Node, for the checker of TypeScript 7 is asked over a pipe that Bun does not have.
 */

/** The method that gives a procedure its code, in oRPC and in most libraries like it. */
const HANDLER = "handler";

export interface Returned {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  /** The names around it, from the outside in: `tags.list`. */
  readonly name: string;
  readonly isStream: boolean;
  /** Not there for a handler that returns nothing. */
  readonly schema?: JsonSchema;
  /** Values on the way out that hold more than the type they were given for. */
  readonly wider: readonly {
    readonly file: string;
    readonly line: number;
    readonly column: number;
    readonly keys: readonly string[];
  }[];
}

const { values } = parseArgs({
  options: {
    source: { type: "string" },
    only: { type: "string", default: "" },
    to: { type: "string" },
  },
});

if (values.source === undefined || values.to === undefined)
  throw new Error("Give --source <folder> and --to <file>");

const root = resolve(values.source);

/** Names of what a node stands in: a variable or a key. */
function nameOf(node: Node): string {
  const names: string[] = [];

  for (let at: Node | undefined = node.parent; at !== undefined; at = at.parent)
    if ((isVariableDeclaration(at) || isPropertyAssignment(at)) && isIdentifier(at.name))
      names.push(at.name.text);

  return names.toReversed().join(".");
}

function* handlersIn(node: Node): Generator<Node> {
  if (
    isCallExpression(node) &&
    isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === HANDLER
  ) {
    const [handler] = node.arguments;

    if (handler !== undefined) yield handler;
  }

  const children: Node[] = [];

  node.forEachChild((child) => {
    children.push(child);
  });

  for (const child of children) yield* handlersIn(child);
}

const STREAMS: ReadonlySet<string> = new Set([
  "AsyncGenerator",
  "AsyncIterable",
  "AsyncIterableIterator",
  "AsyncIteratorObject",
]);

function placeOf(node: Node, keys: readonly string[] = []) {
  const file = node.getSourceFile();
  const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));

  return { file: relative(root, file.fileName), line: line + 1, column: character + 1, keys };
}

function returnedBy(
  checker: Checker,
  types: ReturnedTypes,
  widerValues: WiderValues,
  handler: Node,
): readonly Returned[] {
  const { file, line, column } = placeOf(handler);
  const place = { file, line, column, name: nameOf(handler) };

  const [signature] = checker.getSignaturesOfType(
    checker.getTypeAtLocation(handler),
    SignatureKind.Call,
  );

  if (signature === undefined) {
    console.log(`No function, so no procedure: ${place.file}:${place.line}`);

    return [];
  }

  const given = checker.getReturnTypeOfSignature(signature);
  const type = checker.getAwaitedType(given) ?? given;
  const isStream = STREAMS.has(type.getSymbol()?.name ?? "") && type.isTypeReference();

  // Of a stream each event is sent as a JSON of its own.
  const [event] = isStream ? checker.getTypeArguments(type) : [type];
  const schema = event === undefined ? undefined : types.schemaOf(event);

  const wider = widerValues.within(handler).map(({ at, keys }) => placeOf(at, keys));

  return [{ ...place, isStream, wider, ...(schema === undefined ? undefined : { schema }) }];
}

const api = new API({ cwd: root });

try {
  const snapshot = api.createSnapshot({ openProjects: [join(root, "tsconfig.json")] });
  const [project] = snapshot.getProjects();

  if (project === undefined) throw new Error(`No project at ${root}`);
  const { program, checker } = project;
  const types = new ReturnedTypes(checker);

  const wider = new WiderValues(checker, (node) => {
    const path = node.getSourceFile().fileName;

    return path.startsWith(`${root}/`) && path.includes("/node_modules/") === false;
  });

  const found = program
    .getSourceFileNames()
    .filter(
      (path) =>
        path.startsWith(`${root}/`) &&
        path.includes("/node_modules/") === false &&
        path.includes(values.only),
    )
    .flatMap((path) => {
      const file = program.getSourceFile(path);

      return file === undefined || file.text.includes(`.${HANDLER}(`) === false
        ? []
        : [...handlersIn(file)].flatMap((handler) => returnedBy(checker, types, wider, handler));
    });

  writeFileSync(values.to, JSON.stringify(found));
  console.log(`${found.length} handlers`);
} finally {
  api.close();
}
