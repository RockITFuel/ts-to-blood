import type { CallExpression, Expression, Node, ParameterDeclaration } from "typescript/ast";
import {
  isArrayLiteralExpression,
  isArrowFunction,
  isAsExpression,
  isAwaitExpression,
  isBinaryExpression,
  isBlock,
  isCallExpression,
  isConditionalExpression,
  isFunctionDeclaration,
  isFunctionExpression,
  isFunctionLike,
  isIdentifier,
  isMethodDeclaration,
  isNonNullExpression,
  isObjectLiteralExpression,
  isParameterDeclaration,
  isParenthesizedExpression,
  isPropertyAssignment,
  isReturnStatement,
  isSpreadAssignment,
  isSpreadElement,
  isVariableDeclaration,
} from "typescript/ast/is";
import { SymbolFlags, TypeFlags, type Checker, type Type } from "typescript/sync";

/**
 * Where an answer has more keys than its type says. TypeScript takes a whole row for a type with
 * fewer columns, and the server sends all of them; Blood sends what the type says. That is safe, but
 * a client may read one of them. It follows what a handler returns back to where a type was given
 * by hand, and compares that with the value that was given for it.
 */
export interface Wider {
  readonly at: Node;
  /** `items[].secret`, from the value that was given for a narrower type. */
  readonly keys: readonly string[];
}

/** What was given for a type that somebody wrote, and where the value itself comes from. */
interface Step {
  readonly given: readonly { readonly type: Type; readonly value: Node }[];
  readonly next: readonly Node[];
}

const from = (next: readonly Node[]): Step => ({ given: [], next });

const givenFor = (type: Type, all: readonly Node[]): Step => ({
  given: all.map((value) => ({ type, value })),
  next: all,
});

const MOST_STEPS = 400;

const DEEPEST = 5;

const isOpen = (type: Type) => (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) !== 0;

export class WiderValues {
  private readonly checker: Checker;
  /** A file of the app and not of a package. */
  /** The calls of a function on the way, for what was given for its parameters. */
  private readonly calls = new Map<Node, CallExpression[]>();
  private readonly isOwn: (node: Node) => boolean;

  constructor(checker: Checker, isOwn: (node: Node) => boolean) {
    this.checker = checker;
    this.isOwn = isOwn;
  }

  /** Every value on the way out of `handler` that is wider than the type it was given for. */
  within(handler: Node): readonly Wider[] {
    const found: Wider[] = [];
    this.calls.clear();
    const seen = new Set<Node>();
    const waiting: Node[] = [handler];

    for (let node = waiting.pop(); node !== undefined; node = waiting.pop()) {
      if (seen.has(node) || seen.size > MOST_STEPS) continue;
      seen.add(node);
      const { given, next } = this.step(node);

      for (const { type, value } of given) {
        const keys = this.extraKeys(this.settled(value), type, "", DEEPEST);

        if (keys.length > 0) found.push({ at: value, keys });
      }

      waiting.push(...next);
    }

    return found;
  }

  /** The type of a value after an `await`. */
  private settled(node: Node): Type {
    const type = this.checker.getTypeAtLocation(node);

    return this.checker.getAwaitedType(type) ?? type;
  }

  private step(node: Node): Step {
    if (
      isArrowFunction(node) ||
      isFunctionExpression(node) ||
      isFunctionDeclaration(node) ||
      isMethodDeclaration(node)
    ) {
      const values = returnedIn(node.body);

      if (node.type === undefined) return from(values);
      const written = this.checker.getTypeFromTypeNode(node.type);
      const type = this.checker.getAwaitedType(written) ?? written;

      return givenFor(type, values);
    }

    if (isVariableDeclaration(node)) {
      const { initializer: value, type } = node;

      if (value === undefined) return from([]);

      return type === undefined
        ? from([value])
        : givenFor(this.checker.getTypeFromTypeNode(type), [value]);
    }

    if (isAsExpression(node))
      return givenFor(this.checker.getTypeFromTypeNode(node.type), [node.expression]);

    if (
      isAwaitExpression(node) ||
      isParenthesizedExpression(node) ||
      isNonNullExpression(node) ||
      isSpreadElement(node)
    )
      return from([node.expression]);

    if (isParameterDeclaration(node)) return this.parameter(node);

    if (isConditionalExpression(node)) return from([node.whenTrue, node.whenFalse]);

    // `a ?? b` and `a || b`; of a comparison both sides lead to nothing with keys.
    if (isBinaryExpression(node)) return from([node.left, node.right]);

    if (isArrayLiteralExpression(node)) return from(node.elements);

    if (isObjectLiteralExpression(node))
      return from(
        node.properties.flatMap((one) => {
          if (isPropertyAssignment(one)) return [one.initializer];

          return isSpreadAssignment(one) ? [one.expression] : [];
        }),
      );

    if (isIdentifier(node)) return from(this.declared(node));

    if (isCallExpression(node)) {
      const functions = this.declared(node.expression).map((one) =>
        isVariableDeclaration(one) && one.initializer !== undefined ? one.initializer : one,
      );

      for (const one of functions) this.calls.set(one, [...(this.calls.get(one) ?? []), node]);

      return from([
        ...functions,
        // `rows.map((row) => …)`: what the callback gives is in the answer.
        ...node.arguments.filter((one) => isFunctionLike(one)),
      ]);
    }

    return from([]);
  }

  /** A function that hands on what it was given: what the calls on the way gave for this parameter. */
  private parameter(node: ParameterDeclaration): Step {
    const { parent, type } = node;
    const at = isFunctionLike(parent) ? parent.parameters.findIndex((one) => one === node) : -1;

    const all = (this.calls.get(parent) ?? []).flatMap((call) => {
      const value = call.arguments[at];

      return value === undefined ? [] : [value];
    });

    return type === undefined ? from(all) : givenFor(this.checker.getTypeFromTypeNode(type), all);
  }

  private declared(name: Expression): readonly Node[] {
    const symbol = this.checker.getSymbolAtLocation(name);

    if (symbol === undefined) return [];

    // The checker ends on the question what a name stands for that stands for nothing else.
    const isAlias = (symbol.flags & SymbolFlags.Alias) !== 0;
    const { declarations } = isAlias ? this.checker.getAliasedSymbol(symbol) : symbol;

    return declarations.flatMap((one) => {
      const node = one.resolve();

      return node !== undefined && this.isOwn(node) ? [node] : [];
    });
  }

  private extraKeys(value: Type, asked: Type, at: string, deep: number): readonly string[] {
    if (value.id === asked.id || deep === 0 || isOpen(value) || isOpen(asked)) return [];

    // Of a union each member has to fit somewhere: what fits one of them whole is not wider.
    if (value.isUnionType() || asked.isUnionType()) {
      const members = asked.isUnionType() ? asked.getTypes() : [asked];

      return (value.isUnionType() ? value.getTypes() : [value]).flatMap((one) => {
        const all = members
          .filter((member) => this.checker.isTypeAssignableTo(one, member))
          .map((member) => this.extraKeys(one, member, at, deep - 1));

        return all.toSorted((a, b) => a.length - b.length)[0] ?? [];
      });
    }

    if (this.checker.isArrayType(value) && this.checker.isArrayType(asked)) {
      const [own, wanted] = [value, asked].map((list) =>
        list.isTypeReference() ? this.checker.getTypeArguments(list)[0] : undefined,
      );

      return own === undefined || wanted === undefined
        ? []
        : this.extraKeys(own, wanted, `${at}[]`, deep - 1);
    }

    if (value.isObjectType() === false && value.isIntersectionType() === false) return [];

    // A table with open keys takes every key, and a method is not sent.
    if (asked.isObjectType() === false && asked.isIntersectionType() === false) return [];

    if (asked.getIndexInfos().length > 0 || value.getCallSignatures().length > 0) return [];

    return value.getProperties().flatMap((property) => {
      const place = at === "" ? property.name : `${at}.${property.name}`;
      const wanted = asked.getProperty(property.name);
      const type = this.checker.getTypeOfSymbol(property);

      if (wanted !== undefined)
        return this.extraKeys(type, this.checker.getTypeOfSymbol(wanted), place, deep - 1);

      return type.getCallSignatures().length > 0 ? [] : [place];
    });
  }
}

/** The values that a function gives back, without those of a function inside it. */
function returnedIn(body: Node | undefined): readonly Node[] {
  if (body === undefined) return [];

  if (isBlock(body) === false) return [body];
  const found: Node[] = [];

  const look = (node: Node): void => {
    if (isFunctionLike(node)) return;

    if (isReturnStatement(node) && node.expression !== undefined) found.push(node.expression);

    node.forEachChild(look);
  };

  body.forEachChild(look);

  return found;
}
