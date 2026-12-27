import ts from "typescript";
import type { AskedRight, Guard } from "../model.ts";
import { answerKey, Conditions, isRight, type Atom, type Needs } from "./conditions.ts";
import type { AppSource } from "./source.ts";
import { bare, DEEPEST, isFunctionNode, nameOf, oneLine, type FunctionNode } from "./syntax.ts";
import type { AskedGroup, EntryRead, Told, ToldKind } from "./types.ts";
import { functionsIn, Values, type Env } from "./values.ts";

export interface Way {
  /** What can be so instead, and then the right is not asked. */
  readonly unless: readonly Atom[];
  readonly depth: number;
}

type End = "fails" | "returns" | "goes on";

interface Answered {
  readonly right: AskedRight;
  readonly node: ts.Node;
}

/** One procedure. */
export class Reading {
  readonly #source: AppSource;
  readonly #values: Values;
  readonly #conditions: Conditions;
  readonly #groups = new Map<string, AskedGroup>();
  readonly #told = new Map<string, Told>();
  /** Guards that gave a yes or no, by call, until some code is seen to refuse on it. */
  readonly #answers = new Map<string, Answered>();
  /** Functions with a guard in them that were handed over, until one is seen to run. */
  readonly #handed = new Map<FunctionNode, ts.Node>();
  readonly #ran = new Set<FunctionNode>();
  readonly #inside = new Set<string>();

  constructor(source: AppSource) {
    this.#source = source;
    this.#values = new Values(source);
    this.#conditions = new Conditions(source, this.#values);
  }

  /** What the first function of a procedure is given: nothing that anybody knows. */
  top(): Env {
    return this.#values.env([]);
  }

  done(): EntryRead {
    for (const [key, { right, node }] of this.#answers)
      if (this.#conditions.used.has(key) === false)
        this.tell(
          "answer not followed",
          `${right.ask} ${right.action ?? ""} gives yes or no, and nothing was seen to refuse on it`,
          node,
          right,
        );

    for (const [node, at] of this.#handed)
      if (this.#ran.has(node) === false)
        this.tell("call not followed", `nobody saw this run: ${oneLine(node)}`, at);

    return { rights: [...this.#groups.values()], told: [...this.#told.values()] };
  }

  tell(kind: ToldKind, words: string, node: ts.Node, right?: AskedRight): void {
    const at = this.#source.placeOf(node);
    const told = right === undefined ? { kind, words, at } : { kind, words, at, right };
    this.#told.set(`${kind} ${at} ${words}`, told);
  }

  /** Runs a function that is given somewhere. False when it is none that can be read. */
  runs(given: ts.Expression, env: Env, way: Way): boolean {
    const plain = bare(given);

    if (ts.isCallExpression(plain)) {
      const asked = this.#source.guardOf(plain.expression);

      // `use(withRole("coach"))`: the call makes the guard, and to run it is to ask.
      if (asked !== undefined) {
        this.#call(plain, env, way);

        return true;
      }
    }

    const value = this.#values.of(plain, env);

    if (value.fn === undefined) return false;
    this.#walk(value.fn.node, value.fn.env, [], way);

    return true;
  }

  // --- the walk

  /** The code refuses unless these hold. */
  #require(needs: Needs, node: ts.Node, way: Way): void {
    for (const need of needs) {
      const all = [...need, ...way.unless];
      const rights = need.filter(isRight);
      const [first] = rights;

      if (first === undefined) {
        if (need.some((atom) => isRight(atom) === false && atom.isAboutPerson?.() === true))
          this.tell("refuses by who asks", `it goes on only when ${oneLine(node)} is not so`, node);
        continue;
      }

      const words = all.flatMap((atom) => (isRight(atom) ? [] : [atom.words]));

      if (words.length > 0) {
        for (const { right } of rights)
          this.tell(
            "on a condition",
            `${right.ask} ${right.action ?? ""} is not asked when ${words.join(", or when ")}`,
            node,
            right,
          );
        continue;
      }

      const any = all.flatMap((atom) => (isRight(atom) ? [atom.right] : []));
      this.#groups.set(JSON.stringify(any), { any, at: first.at });
    }
  }

  #walk(node: FunctionNode, env: Env, extra: readonly Atom[], way: Way): void {
    this.#ran.add(node);

    if (node.body === undefined || way.depth > DEEPEST) {
      if (way.depth > DEEPEST) this.tell("call not followed", "calls go deeper than is read", node);

      return;
    }

    const key = `${node.getSourceFile().fileName}:${node.pos}`;

    // It calls itself: what it asks was asked the first time.
    if (this.#inside.has(key)) return;
    this.#inside.add(key);
    const inner = { unless: [...way.unless, ...extra], depth: way.depth + 1 };

    if (ts.isBlock(node.body)) this.#block(node.body.statements, env, inner);
    else this.#expression(node.body, env, inner);
    this.#inside.delete(key);
  }

  #block(statements: readonly ts.Statement[], env: Env, start: Way): void {
    let way = start;

    for (const [at, statement] of statements.entries()) {
      if (ts.isIfStatement(statement) === false) {
        this.#statement(statement, env, way);
        continue;
      }

      const { expression, thenStatement, elseStatement } = statement;
      this.#expression(expression, env, way);
      const end = this.#endOf([thenStatement]);

      if (end === "fails") {
        this.#require(this.#conditions.of(expression, false, env), expression, way);

        if (elseStatement !== undefined) this.#statement(elseStatement, env, way);
        continue;
      }

      if (elseStatement !== undefined && this.#endOf([elseStatement]) === "fails") {
        this.#require(this.#conditions.of(expression, true, env), expression, way);
        this.#statement(thenStatement, env, way);
        continue;
      }

      // `if (may) return; throw …`
      if (
        end === "returns" &&
        elseStatement === undefined &&
        this.#endOf(statements.slice(at + 1)) === "fails"
      ) {
        this.#require(this.#conditions.of(expression, true, env), expression, way);
        this.#statement(thenStatement, env, way);

        return;
      }

      const [yes, no] = [`not ${oneLine(expression)}`, oneLine(expression)];
      this.#statement(thenStatement, env, onlyWhen(way, yes));

      if (elseStatement !== undefined) this.#statement(elseStatement, env, onlyWhen(way, no));

      // Whoever left here is asked nothing that stands below.
      if (end === "returns") way = onlyWhen(way, no);
    }
  }

  #statement(statement: ts.Statement, env: Env, way: Way): void {
    if (ts.isBlock(statement)) return this.#block(statement.statements, env, way);

    if (ts.isIfStatement(statement)) return this.#block([statement], env, way);

    if (ts.isFunctionDeclaration(statement) || ts.isThrowStatement(statement)) return;

    if (ts.isTryStatement(statement)) {
      const { tryBlock, catchClause, finallyBlock } = statement;

      const isPassedOn =
        catchClause === undefined || this.#endOf(catchClause.block.statements) === "fails";

      this.#block(
        tryBlock.statements,
        env,
        isPassedOn ? way : onlyWhen(way, "the catch around it takes the refusal"),
      );

      if (catchClause !== undefined)
        this.#block(catchClause.block.statements, env, onlyWhen(way, "nothing goes wrong"));

      if (finallyBlock !== undefined) this.#block(finallyBlock.statements, env, way);

      return;
    }

    if (
      ts.isForOfStatement(statement) ||
      ts.isForStatement(statement) ||
      ts.isForInStatement(statement) ||
      ts.isWhileStatement(statement)
    ) {
      const over = ts.isForStatement(statement) ? "the loop" : oneLine(statement.expression);

      if (ts.isForStatement(statement) === false) this.#expression(statement.expression, env, way);
      this.#statement(statement.statement, env, onlyWhen(way, `${over} has nothing in it`));

      return;
    }

    if (ts.isSwitchStatement(statement)) {
      this.#expression(statement.expression, env, way);

      for (const clause of statement.caseBlock.clauses)
        this.#block(
          clause.statements,
          env,
          onlyWhen(way, `${oneLine(statement.expression)} is another case`),
        );

      return;
    }

    ts.forEachChild(statement, (child) => {
      this.#below(child, env, way);
    });
  }

  /** Below a statement or an expression without a rule of its own. */
  #below(node: ts.Node, env: Env, way: Way): void {
    if (isFunctionNode(node)) return;

    if (ts.isExpression(node)) this.#expression(node, env, way);
    else if (ts.isStatement(node)) this.#statement(node, env, way);
    else
      ts.forEachChild(node, (child) => {
        this.#below(child, env, way);
      });
  }

  #expression(node: ts.Expression, env: Env, way: Way): void {
    if (isFunctionNode(node)) return;

    if (ts.isConditionalExpression(node)) {
      this.#expression(node.condition, env, way);

      if (this.#isFailing(node.whenTrue))
        this.#require(this.#conditions.of(node.condition, false, env), node, way);
      else if (this.#isFailing(node.whenFalse))
        this.#require(this.#conditions.of(node.condition, true, env), node, way);
      this.#expression(node.whenTrue, env, onlyWhen(way, `not ${oneLine(node.condition)}`));
      this.#expression(node.whenFalse, env, onlyWhen(way, oneLine(node.condition)));

      return;
    }

    if (ts.isBinaryExpression(node) && isShort(node.operatorToken.kind)) {
      this.#expression(node.left, env, way);
      this.#expression(node.right, env, onlyWhen(way, `${oneLine(node.left)} decides by itself`));

      return;
    }

    if (ts.isCallExpression(node)) return this.#call(node, env, way);

    ts.forEachChild(node, (child) => {
      this.#below(child, env, way);
    });
  }

  #call(call: ts.CallExpression, env: Env, way: Way): void {
    this.#expression(call.expression, env, way);

    for (const argument of call.arguments) this.#expression(argument, env, way);
    const guard = this.#source.guardOf(call.expression);

    if (guard === "of a guard's name")
      return this.tell(
        "guard not read",
        `${oneLine(call)} has the name of a guard, and its code was not found`,
        call,
      );

    if (guard !== undefined) return this.#guard(call, guard, env, way);

    for (const argument of call.arguments)
      for (const fn of functionsIn(this.#values.of(argument, env)))
        if (this.#source.reaches(fn.node)) this.#handed.set(fn.node, argument);
    const called = this.#values.calledBy(call, env);

    if (called !== undefined) {
      if (this.#source.reaches(called.node) || this.#hasGuardIn(called.env))
        this.#walk(called.node, called.env, [], way);

      return;
    }

    if (this.#source.isLost(call))
      this.tell(
        "call not followed",
        `${oneLine(call.expression)} has no code that was found`,
        call,
      );

    // Code of a library: what it is given can run, or not.
    const name = nameOf(call.expression);

    const inside = this.#source.is("runs", name)
      ? way
      : onlyWhen(way, `${name ?? "it"} does not run it`);

    for (const argument of call.arguments)
      for (const fn of functionsIn(this.#values.of(argument, env)))
        if (this.#source.reaches(fn.node)) this.#walk(fn.node, fn.env, [], inside);
  }

  #guard(call: ts.CallExpression, guard: Guard, env: Env, way: Way): void {
    // It asks no right, such as whether anybody is signed in.
    if (guard.gives === undefined) return;
    const right = guard.gives(call.arguments.map((one) => this.#values.of(one, env)));

    if (right === undefined)
      return this.tell(
        "guard not read",
        `${guard.name} asks a right that does not stand there: ${oneLine(call)}`,
        call,
      );

    if (guard.how === "answers") {
      this.#answers.set(answerKey(call, right), { right, node: call });

      return;
    }

    this.#require([[{ right, at: this.#source.placeOf(call) }]], call, way);
  }

  /** Whether it is handed a function with a guard in it, which it can run. */
  #hasGuardIn({ values }: Env): boolean {
    return [...values.values()].some((value) =>
      functionsIn(value).some(({ node }) => this.#source.reaches(node)),
    );
  }

  // --- where a way ends

  #isFailing(given: ts.Expression, depth = 0): boolean {
    let node = given;

    while (ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node)) node = node.expression;

    if (ts.isYieldExpression(node) && node.expression !== undefined) {
      const inner = bare(node.expression);

      if (ts.isNewExpression(inner)) return this.#source.yieldsErrors;
      node = inner;
    }

    if (ts.isCallExpression(node) === false) return false;

    if (this.#source.is("fails", nameOf(node.expression))) return true;
    const called = this.#source.functionOf(this.#source.declarationOf(bare(node.expression)));

    // One that can also go back without refusing is none: `if (may) return; throw …`.
    return (
      called?.body !== undefined &&
      ts.isBlock(called.body) &&
      depth < DEEPEST &&
      this.#endOf(called.body.statements, depth + 1) === "fails"
    );
  }

  #endOf(statements: readonly ts.Statement[], depth = 0): End {
    for (const statement of statements) {
      if (ts.isThrowStatement(statement)) return "fails";

      if (ts.isReturnStatement(statement))
        return statement.expression !== undefined && this.#isFailing(statement.expression, depth)
          ? "fails"
          : "returns";

      if (ts.isExpressionStatement(statement) && this.#isFailing(statement.expression, depth))
        return "fails";

      if (ts.isBlock(statement)) {
        const end = this.#endOf(statement.statements, depth);

        if (end !== "goes on") return end;
      }

      if (ts.isIfStatement(statement)) {
        const { thenStatement, elseStatement } = statement;

        const ends = [
          this.#endOf([thenStatement], depth),
          elseStatement === undefined ? "goes on" : this.#endOf([elseStatement], depth),
        ];

        if (ends.every((end) => end === "fails")) return "fails";

        // Some ways leave here with an answer, so the whole does not always fail.
        if (ends.includes("returns")) return "returns";
      }
    }

    return "goes on";
  }
}

const isShort = (kind: ts.SyntaxKind) =>
  kind === ts.SyntaxKind.AmpersandAmpersandToken ||
  kind === ts.SyntaxKind.BarBarToken ||
  kind === ts.SyntaxKind.QuestionQuestionToken;

const onlyWhen = ({ unless, depth }: Way, words: string): Way => ({
  unless: [...unless, { words }],
  depth,
});
