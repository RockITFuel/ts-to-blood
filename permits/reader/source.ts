import ts from "typescript";
import type { Guard } from "../model.ts";
import { bare, DEEPEST, isFunctionNode, nameOf, wrapperOf, type FunctionNode } from "./syntax.ts";
import type { EntryShape } from "./types.ts";

/** `builder` of `builder.orders.use(a).handler`; empty when a chain starts with no name. */
function rootOf(from: ts.Expression): string {
  const node = bare(from);

  if (ts.isIdentifier(node)) return node.text;

  return ts.isPropertyAccessExpression(node) || ts.isCallExpression(node)
    ? rootOf(node.expression)
    : "";
}

/** The source of an app: what a name stands for, which function is a guard, and how a procedure is made. */
export class AppSource {
  readonly #checker: ts.TypeChecker;
  readonly #guards: readonly Guard[];
  readonly #shape: EntryShape;
  readonly #placeOf: (file: ts.SourceFile) => string;
  readonly #reaching = new Map<FunctionNode, boolean>();

  constructor(
    checker: ts.TypeChecker,
    guards: readonly Guard[],
    shape: EntryShape,
    /** The path of a file as people name it. */
    placeOf: (file: ts.SourceFile) => string,
  ) {
    this.#checker = checker;
    this.#guards = guards;
    this.#shape = shape;
    this.#placeOf = placeOf;
  }

  /** Every procedure of a program: the calls that take a handler at the end of a chain. */
  entriesIn(file: ts.SourceFile): readonly ts.CallExpression[] {
    const found: ts.CallExpression[] = [];
    const roots = this.#shape.roots === undefined ? undefined : new Set(this.#shape.roots);

    const look = (node: ts.Node): void => {
      // `const authed = builder.use(..)`: what starts with it is a procedure too.
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer !== undefined &&
        roots?.has(rootOf(node.initializer)) === true
      )
        roots.add(node.name.text);

      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        this.#shape.handler.includes(node.expression.name.text) &&
        roots?.has(rootOf(node.expression)) !== false
      )
        found.push(node);
      else ts.forEachChild(node, look);
    };

    look(file);

    return found;
  }

  placeOf(node: ts.Node): string {
    const file = node.getSourceFile();
    const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));

    return `${this.#placeOf(file)}:${line + 1}`;
  }

  is(list: "fails" | "runs" | "wraps" | "negates", name: string | undefined): boolean {
    return name !== undefined && this.#shape[list]?.includes(name) === true;
  }

  isPerson(text: string): boolean {
    return this.#guards.some(
      ({ is }) => is !== undefined && (text === is || text.startsWith(`${is}.`)),
    );
  }

  get yieldsErrors(): boolean {
    return this.#shape.yieldsErrors === true;
  }

  /** The middleware of a chain, the outermost first, also of a chain that begins in another constant. */
  stepsOf(from: ts.Expression, depth = 0): readonly ts.Expression[] {
    const node = bare(from);

    if (depth > DEEPEST * 2) return [];

    if (ts.isPropertyAccessExpression(node)) return this.stepsOf(node.expression, depth + 1);

    if (ts.isCallExpression(node)) {
      const before = this.stepsOf(node.expression, depth + 1);
      const isStep = this.#shape.middleware.includes(nameOf(node.expression) ?? "");

      return isStep ? [...before, ...node.arguments.map((step) => this.#given(step))] : before;
    }

    const declared = this.declarationOf(node);

    return declared !== undefined &&
      ts.isVariableDeclaration(declared) &&
      declared.initializer !== undefined
      ? this.stepsOf(declared.initializer, depth + 1)
      : [];
  }

  /** `const open = withRole("x"); base.use(open)`: the step is the call that the constant holds. */
  #given(step: ts.Expression, depth = 0): ts.Expression {
    const declared = ts.isIdentifier(step) ? this.declarationOf(step) : undefined;

    const held =
      declared !== undefined && ts.isVariableDeclaration(declared)
        ? declared.initializer && bare(declared.initializer)
        : undefined;

    return held !== undefined && ts.isCallExpression(held) && depth < DEEPEST
      ? this.#given(held, depth + 1)
      : step;
  }

  declarationOf(node: ts.Node): ts.Declaration | undefined {
    const at = ts.isPropertyAccessExpression(node) ? node.name : node;
    const found = this.#checker.getSymbolAtLocation(at);

    if (found === undefined) return undefined;

    const symbol =
      (found.flags & ts.SymbolFlags.Alias) === 0 ? found : this.#checker.getAliasedSymbol(found);

    return symbol.valueDeclaration ?? symbol.declarations?.[0];
  }

  /** `{ input }` in an object literal: the value, and not the property. */
  shorthandOf(node: ts.ShorthandPropertyAssignment): ts.Declaration | undefined {
    const found = this.#checker.getShorthandAssignmentValueSymbol(node);

    const symbol =
      found !== undefined && (found.flags & ts.SymbolFlags.Alias) !== 0
        ? this.#checker.getAliasedSymbol(found)
        : found;

    return symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  }

  /** The function that a declaration or an expression is, also behind a wrapper. */
  functionOf(node: ts.Node | undefined, depth = 0): FunctionNode | undefined {
    if (node === undefined || depth > DEEPEST) return undefined;

    if (isFunctionNode(node)) return node.body === undefined ? undefined : node;

    if (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node))
      return this.functionOf(node.initializer, depth + 1);

    if (ts.isExpression(node) === false) return undefined;
    const plain = bare(node);

    if (isFunctionNode(plain)) return plain;

    if (ts.isIdentifier(plain) || ts.isPropertyAccessExpression(plain))
      return this.functionOf(this.declarationOf(plain), depth + 1);

    if (ts.isCallExpression(plain) === false || this.is("wraps", wrapperOf(plain)) === false)
      return undefined;

    return plain.arguments
      .map((argument) => this.functionOf(argument, depth + 1))
      .find((one) => one !== undefined);
  }

  /** A guard by its name and its file. One that could not be followed to its file is told apart. */
  guardOf(callee: ts.Expression): Guard | "of a guard's name" | undefined {
    const name = nameOf(callee);
    const named = this.#guards.filter((guard) => guard.name === name);

    if (named.length === 0) return undefined;
    const declared = this.declarationOf(bare(callee));

    if (declared === undefined) return "of a guard's name";
    const file = this.#placeOf(declared.getSourceFile());

    return named.find((guard) => file.endsWith(guard.file));
  }

  /** Whether a guard, or a call that nobody can follow, stands anywhere below a function: the rest is not walked. */
  reaches(from: FunctionNode): boolean {
    const known = this.#reaching.get(from);

    if (known !== undefined) return known;
    const seen = new Set<FunctionNode>([from]);

    for (const one of seen) {
      let isFound = this.#reaching.get(one) === true;

      const look = (node: ts.Node): void => {
        if (isFound) return;

        if (ts.isCallExpression(node)) {
          if (this.guardOf(node.expression) !== undefined || this.isLost(node)) {
            isFound = true;

            return;
          }

          const next = this.functionOf(this.declarationOf(bare(node.expression)));

          if (next !== undefined && this.#reaching.get(next) !== false) seen.add(next);
        }

        ts.forEachChild(node, look);
      };

      if (one.body !== undefined) look(one.body);

      if (isFound) {
        this.#reaching.set(from, true);

        return true;
      }
    }

    // None of them reaches one, whichever of them is asked.
    for (const one of seen) this.#reaching.set(one, false);

    return false;
  }

  /** A call of a member that the app declares without a body, such as one of an interface. */
  isLost({ expression }: ts.CallExpression): boolean {
    const callee = bare(expression);

    if (ts.isPropertyAccessExpression(callee) === false) return false;
    const declared = this.declarationOf(callee);

    return (
      declared !== undefined &&
      declared.getSourceFile().isDeclarationFile === false &&
      (ts.isMethodSignature(declared) || ts.isPropertySignature(declared))
    );
  }
}
