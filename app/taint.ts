import ts from "typescript";
import { bare, type FunctionNode } from "../permits/reader/syntax.ts";
import type { App } from "./program.ts";

/**
 * Which fields of the input a value is made from, followed by name through variables and the arguments of functions of the
 * app. It goes by the text and the symbols alone, so it needs no types and can say too much, never where it came from.
 */

/** The whole input, before a property of it is taken. */
const WHOLE = "*";

export type Fields = ReadonlySet<string>;

const NOTHING: Fields = new Set();

/** `[index, draft]` of `drafts.entries()`: the index is a place in the list, and made from no field. */
function withoutIndex(name: ts.BindingName, list: ts.Expression): ts.BindingName {
  const isEntries =
    ts.isCallExpression(list) &&
    ts.isPropertyAccessExpression(list.expression) &&
    list.expression.name.text === "entries";

  const [, item] = isEntries && ts.isArrayBindingPattern(name) ? name.elements : [];

  return item !== undefined && ts.isBindingElement(item) ? item.name : name;
}

export class InputTaint {
  readonly #app: App;
  readonly #of = new Map<ts.Declaration, Set<string>>();
  #hasGrown = false;

  /** `handler` takes `{ input }` or one object with it; `functions` are all that it reaches. */
  constructor(app: App, handler: FunctionNode, functions: readonly FunctionNode[]) {
    this.#app = app;
    const [first] = handler.parameters;

    if (first !== undefined) this.#seed(first.name);

    // Each round carries a field one call further; more than this many in a row is rare.
    for (let round = 0; round < 8; round += 1) {
      this.#hasGrown = false;

      for (const { body } of functions) if (body !== undefined) this.#walk(body);

      if (this.#hasGrown === false) break;
    }
  }

  #seed(name: ts.BindingName): void {
    if (ts.isObjectBindingPattern(name)) {
      for (const element of name.elements)
        if ((element.propertyName ?? element.name).getText() === "input")
          this.#add(element, [WHOLE]);
    } else if (ts.isIdentifier(name) && ts.isParameter(name.parent))
      // `(request) => …`: the property `input` of it is the whole input.
      this.#add(name.parent, ["request"]);
  }

  #add(declared: ts.Declaration, fields: Iterable<string>): void {
    const own = this.#of.get(declared) ?? new Set<string>();
    const before = own.size;

    for (const one of fields) own.add(one);

    if (own.size === before) return;
    this.#of.set(declared, own);
    this.#hasGrown = true;
  }

  #bind(name: ts.BindingName, fields: Fields): void {
    if (fields.size === 0) return;

    if (ts.isIdentifier(name)) {
      const { parent } = name;

      if (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent))
        this.#add(parent, fields);

      return;
    }

    for (const element of name.elements)
      if (ts.isBindingElement(element)) {
        const taken = (element.propertyName ?? element.name).getText();

        this.#bind(element.name, fields.has(WHOLE) ? new Set([taken]) : fields);
      }
  }

  #walk(node: ts.Node): void {
    if (ts.isVariableDeclaration(node) && node.initializer !== undefined)
      this.#bind(node.name, this.of(node.initializer));
    else if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer))
      for (const { name } of node.initializer.declarations)
        this.#bind(withoutIndex(name, node.expression), this.of(node.expression));
    else if (ts.isCallExpression(node)) this.#call(node);

    ts.forEachChild(node, (child) => this.#walk(child));
  }

  #call(call: ts.CallExpression): void {
    const callee = bare(call.expression);
    const next = this.#app.source.functionOf(this.#app.source.declarationOf(callee));

    if (next !== undefined)
      for (const [at, parameter] of next.parameters.entries()) {
        const argument = call.arguments[at];

        if (argument !== undefined) this.#bind(parameter.name, this.of(argument));
      }

    // `drafts.map((draft) => …)`: what a list is made from, each of its items is.
    if (ts.isPropertyAccessExpression(callee)) {
      const items = this.of(callee.expression);

      for (const argument of call.arguments)
        if (ts.isArrowFunction(argument) || ts.isFunctionExpression(argument))
          // The second parameter of a callback is a place in the list, and made from no field.
          for (const { name } of argument.parameters.slice(
            0,
            callee.name.text === "reduce" ? 2 : 1,
          ))
            this.#bind(name, items);
    }
  }

  /** The fields of the input that this value is made from. */
  of(expression: ts.Node): Fields {
    if (ts.isIdentifier(expression)) {
      const declared = ts.isShorthandPropertyAssignment(expression.parent)
        ? this.#app.source.shorthandOf(expression.parent)
        : this.#app.source.declarationOf(expression);

      return (declared && this.#of.get(declared)) ?? NOTHING;
    }

    if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) return NOTHING;

    if (ts.isPropertyAccessExpression(expression)) {
      const from = this.of(expression.expression);

      if (from.has(WHOLE)) return new Set([expression.name.text]);

      return from.has("request") && expression.name.text === "input" ? new Set([WHOLE]) : from;
    }

    const found = new Set<string>();

    const look = (child: ts.Node) => {
      if (ts.isPropertyAssignment(child))
        for (const one of this.of(child.initializer)) found.add(one);
      else for (const one of this.of(child)) found.add(one);
    };

    ts.forEachChild(expression, look);

    return found;
  }
}
