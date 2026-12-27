import ts from "typescript";
import type { Given } from "../model.ts";
import type { AppSource } from "./source.ts";
import {
  bare,
  DEEPEST,
  isFunctionNode,
  keyOf,
  keyOfBinding,
  oneLine,
  onlyAnswerOf,
  type FunctionNode,
} from "./syntax.ts";

export interface Bound extends Given {
  readonly fields?: ReadonlyMap<string, Bound>;
  readonly fn?: { readonly node: FunctionNode; readonly env: Env };
}

/** What the parameters of a call hold. Each call has its own. */
export interface Env {
  readonly id: number;
  readonly values: ReadonlyMap<ts.Node, Bound>;
}

/** Also those in an object: `tryPromise({ try: () => … })`. */
export const functionsIn = ({ fn, fields }: Bound): readonly NonNullable<Bound["fn"]>[] => [
  ...(fn === undefined ? [] : [fn]),
  ...[...(fields?.values() ?? [])].flatMap(functionsIn),
];

/** What the expressions of the source hold, with the arguments of the call that led there. */
export class Values {
  readonly #source: AppSource;
  #envs = 0;

  constructor(source: AppSource) {
    this.#source = source;
  }

  env(given: Iterable<readonly [ts.Node, Bound]>): Env {
    this.#envs += 1;

    return { id: this.#envs, values: new Map(given) };
  }

  of(given: ts.Expression, env: Env, depth = 0): Bound {
    const node = bare(given);
    const unknown: Bound = { text: `?${oneLine(node)}` };

    if (depth > DEEPEST) return unknown;

    if (ts.isStringLiteralLike(node))
      return { text: JSON.stringify(node.text), literal: node.text };

    if (
      ts.isNumericLiteral(node) ||
      node.kind === ts.SyntaxKind.TrueKeyword ||
      node.kind === ts.SyntaxKind.FalseKeyword ||
      node.kind === ts.SyntaxKind.NullKeyword
    )
      return { text: node.getText() };

    if (isFunctionNode(node)) return { text: "a function", fn: { node, env } };

    if (ts.isIdentifier(node))
      return this.#declared(this.#source.declarationOf(node), node.text, env, depth);

    if (ts.isPropertyAccessExpression(node)) return this.#member(node, env, depth);

    if (ts.isObjectLiteralExpression(node)) return this.#object(node, env, depth);

    if (ts.isCallExpression(node)) return this.#answerOf(node, env, depth) ?? unknown;

    return unknown;
  }

  #member(node: ts.PropertyAccessExpression, env: Env, depth: number): Bound {
    const base = this.of(node.expression, env, depth + 1);
    const field = base.fields?.get(node.name.text);

    if (field !== undefined) return field;

    // A field that was not written out can stand in a spread.
    if (base.fields !== undefined || base.text.startsWith("?")) {
      const fn = this.#source.functionOf(this.#source.declarationOf(node));

      return fn === undefined
        ? { text: `?${oneLine(node)}` }
        : { text: "a function", fn: { node: fn, env } };
    }

    return { text: `${base.text}.${node.name.text}` };
  }

  #object(node: ts.ObjectLiteralExpression, env: Env, depth: number): Bound {
    const fields = new Map<string, Bound>();

    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) {
        const more = this.of(property.expression, env, depth + 1).fields;

        if (more === undefined) fields.set("...", { text: `?${oneLine(property)}` });
        else for (const [key, value] of more) fields.set(key, value);
        continue;
      }

      const key = keyOf(property.name);

      if (key === undefined) fields.set("...", { text: `?${oneLine(property)}` });
      else if (ts.isPropertyAssignment(property))
        fields.set(key, this.of(property.initializer, env, depth + 1));
      else if (ts.isShorthandPropertyAssignment(property))
        fields.set(key, this.#declared(this.#source.shorthandOf(property), key, env, depth));
      else if (ts.isMethodDeclaration(property))
        fields.set(key, { text: "a function", fn: { node: property, env } });
    }

    return { text: `?${oneLine(node)}`, fields };
  }

  #declared(declared: ts.Declaration | undefined, name: string, env: Env, depth: number): Bound {
    if (declared === undefined) return { text: name === "undefined" ? name : `?${name}` };
    const known = env.values.get(declared);

    if (known !== undefined) return known;
    const fn = this.#source.functionOf(declared);

    if (fn !== undefined) return { text: "a function", fn: { node: fn, env } };

    if (ts.isParameter(declared)) return { text: name };

    if (ts.isVariableDeclaration(declared)) {
      const loop = declared.parent.parent;

      if (ts.isForOfStatement(loop)) {
        const { text } = this.of(loop.expression, env, depth + 1);

        return { text: text.startsWith("?") ? text : `each of ${text}` };
      }

      const isConstant = (ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) !== 0;

      if (isConstant === false || declared.initializer === undefined) return { text: `?${name}` };
      const value = this.of(declared.initializer, env, depth + 1);

      // A constant of a module that nobody can read, such as a policy that a builder made, is named by its name: that is
      // what a person looks for, and it says which of two policies it is.
      const isNamed =
        ts.isSourceFile(loop.parent) &&
        ts.isIdentifier(declared.name) &&
        value.text.startsWith("?") &&
        value.fields === undefined;

      return isNamed ? { text: declared.name.getText() } : value;
    }

    if (ts.isBindingElement(declared)) return this.#bound(declared, name, env, depth);

    return { text: `?${name}` };
  }

  /** `const { teamId } = input`, and `({ input }) => …`, where the handler gives it its name. */
  #bound(element: ts.BindingElement, name: string, env: Env, depth: number): Bound {
    const key =
      element.propertyName === undefined ? name : (keyOf(element.propertyName) ?? undefined);

    const pattern = element.parent;

    if (key === undefined || element.dotDotDotToken !== undefined || element.initializer)
      return { text: `?${name}` };
    const holder = pattern.parent;

    const base = ts.isBindingElement(holder)
      ? this.#bound(holder, keyOfBinding(holder), env, depth + 1)
      : this.#ofHolder(holder, env, depth);

    if (base === undefined) return { text: key };
    const field = base.fields?.get(key);

    if (field !== undefined) return field;

    return base.text.startsWith("?") || base.fields !== undefined
      ? { text: `?${name}` }
      : { text: `${base.text}.${key}` };
  }

  /** Undefined for a parameter that nobody gave anything: that of the handler itself. */
  #ofHolder(
    holder: ts.ParameterDeclaration | ts.VariableDeclaration,
    env: Env,
    depth: number,
  ): Bound | undefined {
    if (ts.isParameter(holder)) return env.values.get(holder);

    return holder.initializer === undefined
      ? { text: "?" }
      : this.of(holder.initializer, env, depth + 1);
  }

  /** What a call gives back: of a guard its person, of a small function its one answer. */
  #answerOf(call: ts.CallExpression, env: Env, depth: number): Bound | undefined {
    const guard = this.#source.guardOf(call.expression);

    if (guard === "of a guard's name") return undefined;

    if (guard !== undefined) return guard.is === undefined ? undefined : { text: guard.is };
    const called = this.calledBy(call, env);

    if (called === undefined) return undefined;
    const answer = onlyAnswerOf(called.node);

    return answer === undefined ? undefined : this.of(answer, called.env, depth + 1);
  }

  /** The function behind a call, with its parameters as this call fills them. */
  calledBy(
    call: ts.CallExpression,
    env: Env,
  ): { readonly node: FunctionNode; readonly env: Env } | undefined {
    const callee = bare(call.expression);
    const value = this.of(callee, env);
    const node = value.fn?.node ?? this.#source.functionOf(this.#source.declarationOf(callee));

    if (node === undefined) return undefined;

    const given = node.parameters.map((parameter, at): readonly [ts.Node, Bound] => {
      const argument = call.arguments[at];

      if (argument !== undefined) return [parameter, this.of(argument, env)];

      return [parameter, { text: parameter.initializer === undefined ? "undefined" : "?" }];
    });

    // A closure keeps what stood around it.
    return { node, env: this.env([...(value.fn?.env.values ?? []), ...given]) };
  }
}
