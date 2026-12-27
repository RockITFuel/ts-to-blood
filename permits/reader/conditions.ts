import ts from "typescript";
import type { AskedRight, Guard } from "../model.ts";
import type { AppSource } from "./source.ts";
import { bare, DEEPEST, isFunctionNode, nameOf, oneLine, onlyAnswerOf } from "./syntax.ts";
import type { Env, Values } from "./values.ts";

/** Something that has to be so. With `words` it is nothing about a right. */
export type Atom =
  | { readonly right: AskedRight; readonly at: string }
  | { readonly words: string; readonly isAboutPerson?: () => boolean };

/** Each inner list has at least one that holds; undefined when nobody can say. */
export type Needs = readonly (readonly Atom[])[];

export const isRight = (atom: Atom): atom is Extract<Atom, { readonly right: AskedRight }> =>
  "right" in atom;

const cross = (one: Needs, other: Needs): Needs =>
  one.flatMap((left) => other.map((right) => [...left, ...right]));

export const answerKey = (call: ts.CallExpression, right: AskedRight) =>
  `${call.getSourceFile().fileName}:${call.pos} ${JSON.stringify([right.ask, right.action, right.on])}`;

/** What has to be so for a condition to be yes or no, in rights where it is about those. */
export class Conditions {
  readonly #source: AppSource;
  readonly #values: Values;
  /** The answers of guards that some condition went by. */
  readonly used = new Set<string>();

  constructor(source: AppSource, values: Values) {
    this.#source = source;
    this.#values = values;
  }

  /** What has to be so for `given` to be yes, or no. */
  of(given: ts.Expression, isYes: boolean, env: Env, depth = 0): Needs {
    const node = bare(given);
    const words = `${isYes ? "" : "not "}${oneLine(node)}`;
    const other: Needs = [[{ words, isAboutPerson: () => this.#isAboutPerson(node, env) }]];

    if (depth > DEEPEST) return other;

    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken)
      return this.of(node.operand, isYes === false, env, depth + 1);

    if (ts.isBinaryExpression(node)) return this.#ofBinary(node, isYes, env, depth) ?? other;

    if (ts.isPropertyAccessExpression(node)) {
      const base = this.#constantOf(node.expression) ?? bare(node.expression);

      if (ts.isCallExpression(base)) {
        const guard = this.#source.guardOf(base.expression);

        if (guard !== undefined && guard !== "of a guard's name" && guard.yesIn === node.name.text)
          return this.#asked(base, guard, isYes, env) ?? other;
      }

      return other;
    }

    if (ts.isIdentifier(node)) {
      const constant = this.#constantOf(node);

      return constant === undefined ? other : this.of(constant, isYes, env, depth + 1);
    }

    return ts.isCallExpression(node) ? (this.#ofCall(node, isYes, env, depth) ?? other) : other;
  }

  /** Whether something of the person who asks stands in a condition: what a guard gave back, or what hangs on it. */
  #isAboutPerson(given: ts.Expression, env: Env): boolean {
    let isFound = false;

    const look = (node: ts.Node): void => {
      if (isFound || isFunctionNode(node)) return;

      if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node))
        isFound = this.#source.isPerson(this.#values.of(node, env).text);

      if (isFound === false) ts.forEachChild(node, look);
    };

    look(given);

    return isFound;
  }

  #constantOf(given: ts.Expression): ts.Expression | undefined {
    const node = bare(given);

    if (ts.isIdentifier(node) === false) return undefined;
    const declared = this.#source.declarationOf(node);

    return declared !== undefined &&
      ts.isVariableDeclaration(declared) &&
      (ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) !== 0 &&
      declared.initializer !== undefined
      ? bare(declared.initializer)
      : undefined;
  }

  #ofBinary(node: ts.BinaryExpression, isYes: boolean, env: Env, depth: number): Needs | undefined {
    const { kind } = node.operatorToken;

    const sides = (yes: boolean) =>
      [node.left, node.right].map((side) => this.of(side, yes, env, depth + 1));

    if (kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.BarBarToken) {
      const [left = [], right = []] = sides(isYes);
      const isBoth = (kind === ts.SyntaxKind.AmpersandAmpersandToken) === isYes;

      return isBoth ? [...left, ...right] : cross(left, right);
    }

    const isSame = kind === ts.SyntaxKind.EqualsEqualsEqualsToken;

    if (isSame === false && kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken) return undefined;
    const right = bare(node.right).kind;

    // `=== false`
    if (right === ts.SyntaxKind.TrueKeyword || right === ts.SyntaxKind.FalseKeyword)
      return this.of(
        node.left,
        ((right === ts.SyntaxKind.TrueKeyword) === isSame) === isYes,
        env,
        depth + 1,
      );

    return undefined;
  }

  #ofCall(call: ts.CallExpression, isYes: boolean, env: Env, depth: number): Needs | undefined {
    const [first] = call.arguments;

    if (first !== undefined && this.#source.is("negates", nameOf(call.expression)))
      return this.of(first, isYes === false, env, depth + 1);
    const guard = this.#source.guardOf(call.expression);

    if (guard === "of a guard's name") return undefined;

    if (guard !== undefined)
      return guard.how === "answers" && guard.yesIn === undefined
        ? this.#asked(call, guard, isYes, env)
        : undefined;
    const called = this.#values.calledBy(call, env);

    if (called === undefined || this.#source.reaches(called.node) === false) return undefined;
    const answer = onlyAnswerOf(called.node);

    if (answer === undefined) return undefined;

    return this.of(answer, isYes, called.env, depth + 1);
  }

  #asked(call: ts.CallExpression, guard: Guard, isYes: boolean, env: Env): Needs | undefined {
    const right = guard.gives?.(call.arguments.map((one) => this.#values.of(one, env)));

    if (right === undefined) return undefined;
    this.used.add(answerKey(call, right));

    return [
      [{ right: isYes ? right : { ...right, denied: true }, at: this.#source.placeOf(call) }],
    ];
  }
}
