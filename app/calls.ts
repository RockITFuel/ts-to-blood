import ts from "typescript";
import { isFunctionNode, type FunctionNode } from "../permits/reader/syntax.ts";
import { positionOf, type App, type Position } from "./program.ts";

/**
 * Calls that leave the program: an SDK, the network, a file, a process, or a port that the app declares without a body.
 * It fails closed: a module that the config does not name as a library or the database is outside, and so is a call on a
 * value that nobody has a type of.
 */

export type Category =
  | "MAIL"
  | "FILE"
  | "HTTP"
  | "QUEUE"
  | "PROCESS"
  | "REALTIME"
  | "SDK"
  | "UNKNOWN";

export interface OutsideCall extends Position {
  /** `MailClient.send`, `node:fs: readFileSync`, `fetch` */
  readonly call: string;
  /** The module it comes from; undefined for a global or a port of the app. */
  readonly module: string | undefined;
  readonly category: Category;
}

const GLOBALS_THAT_LEAVE = /^(?:fetch|setTimeout|setInterval|setImmediate|queueMicrotask)$/u;

const MADE_THAT_LEAVES = /^(?:WebSocket|Worker|EventSource)$/u;

const CATEGORIES: readonly (readonly [RegExp, Category])[] = [
  [/mail|postmark|resend|sendgrid|smtp/iu, "MAIL"],
  [/(?:^|[ /:])fs\b|s3|storage|bucket|blob/iu, "FILE"],
  [/^fetch$|https?\b|axios|undici|(?:^|\/)got$/iu, "HTTP"],
  [/queue|bullmq|pg-boss|amqp|kafka|mqtt/iu, "QUEUE"],
  [
    /child_process|worker_threads|^set(?:Timeout|Interval|Immediate)$|^Worker$|^queueMicrotask$/u,
    "PROCESS",
  ],
  [/socket|pusher|EventSource|realtime/iu, "REALTIME"],
];

const categoryOf = (call: string, module: string | undefined): Category =>
  CATEGORIES.find(([matches]) => matches.test(module ?? "") || matches.test(call))?.[1] ?? "SDK";

/** The module of a declaration: of `declare module "x"`, or of the package it stands in. */
function moduleOf(declaration: ts.Declaration): string | undefined {
  for (let at: ts.Node | undefined = declaration.parent; at !== undefined; at = at.parent)
    if (ts.isModuleDeclaration(at) && ts.isStringLiteral(at.name)) return at.name.text;

  const [, name] =
    /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//u.exec(declaration.getSourceFile().fileName) ?? [];

  return name?.replace(/^@types\//u, "");
}

const isOfTheLanguage = (declaration: ts.Declaration) =>
  /\/typescript\/lib\/lib\.[^/]*\.d\.ts$/u.test(declaration.getSourceFile().fileName);

const isAny = (app: App, node: ts.Expression) =>
  (app.checker.getTypeAtLocation(node).flags & ts.TypeFlags.Any) !== 0;

/** The name of the interface or class that a method stands on, else what it is called on in the source. */
function ownerOf(declaration: ts.Declaration, callee: ts.Expression): string {
  const { parent } = declaration;

  if (
    (ts.isInterfaceDeclaration(parent) || ts.isClassDeclaration(parent)) &&
    parent.name !== undefined
  )
    return parent.name.text;

  if (ts.isTypeLiteralNode(parent) && ts.isPropertySignature(parent.parent))
    return parent.parent.name.getText();

  return ts.isPropertyAccessExpression(callee) ? callee.expression.getText() : "";
}

const named = (owner: string, name: string) => (owner === "" ? name : `${owner}.${name}`);

/** What a call leaves the program for; undefined when it stays in it. */
export function outsideCall(
  app: App,
  node: ts.CallExpression | ts.NewExpression,
): OutsideCall | undefined {
  const callee = node.expression;

  if (callee.kind === ts.SyntaxKind.SuperKeyword || callee.kind === ts.SyntaxKind.ImportKeyword)
    return undefined;

  const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : callee.getText();
  const declared = app.source.declarationOf(callee);

  const found = (call: string, module?: string, category = categoryOf(call, module)) => ({
    ...positionOf(app, node),
    call,
    module,
    category,
  });

  if (ts.isNewExpression(node)) return MADE_THAT_LEAVES.test(name) ? found(name) : undefined;

  if (declared === undefined)
    return isAny(app, callee) ? found(callee.getText(), undefined, "UNKNOWN") : undefined;

  const module = moduleOf(declared);

  // `procedure.use(…).handler(…)` of an app's own builder makes a procedure and reaches nothing.
  const { middleware, handler } = app.config.procedures;

  if (ts.isMethodSignature(declared) && [...middleware, ...handler].includes(name))
    return undefined;

  if (isOfTheLanguage(declared)) return GLOBALS_THAT_LEAVE.test(name) ? found(name) : undefined;

  if (module !== undefined) {
    // Node and Bun declare the timers and `fetch` again, as globals.
    if (GLOBALS_THAT_LEAVE.test(name) && ts.isIdentifier(callee)) return found(name);
    const isKnown = app.config.libraries.test(module) || app.config.database.test(module);

    if (isKnown) return undefined;
    const owner = ownerOf(declared, callee);

    return found(ts.isIdentifier(callee) ? `${module}: ${name}` : named(owner, name), module);
  }

  if (ts.isMethodSignature(declared) || ts.isPropertySignature(declared))
    return found(named(ownerOf(declared, callee), name));

  return isAny(app, callee) ? found(callee.getText(), undefined, "UNKNOWN") : undefined;
}

const isOwn = (node: ts.Node) => node.getSourceFile().isDeclarationFile === false;

/**
 * Every function of the app that running these can reach, themselves included: what they call, and what they hand on by
 * name. Each one stands in it once.
 */
export function reachedFrom(app: App, starts: readonly ts.Node[]): readonly FunctionNode[] {
  const reached = new Set<FunctionNode>(
    starts.flatMap((start) => app.source.functionOf(start) ?? []),
  );

  for (const from of reached) {
    const look = (node: ts.Node): void => {
      if (isFunctionNode(node) && node.body !== undefined) reached.add(node);
      else if (ts.isIdentifier(node)) {
        const next = app.source.functionOf(app.source.declarationOf(node));

        if (next !== undefined && isOwn(next)) reached.add(next);
      }

      ts.forEachChild(node, look);
    };

    if (from.body !== undefined) look(from.body);
  }

  return [...reached];
}

/** The calls outside in these nodes, such as function bodies or whole files: each place once, in the order of the source. */
export function outsideCallsIn(app: App, nodes: readonly ts.Node[]): readonly OutsideCall[] {
  const found = new Map<string, OutsideCall>();

  const look = (node: ts.Node): void => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const call = outsideCall(app, node);

      if (call !== undefined)
        found.set(`${call.file}:${call.line}:${call.column}:${call.call}`, call);
    }

    ts.forEachChild(node, look);
  };

  for (const node of nodes) look(node);

  return [...found.values()].toSorted(
    (one, other) =>
      one.file.localeCompare(other.file) || one.line - other.line || one.column - other.column,
  );
}
