import ts from "typescript";
import { identifier, NameRegistry, pascal, snake } from "../contracts/standard/names.ts";
import type { App } from "./program.ts";

/**
 * The shape of a TypeScript type as Blood writes it, with the names that `schema` gives: what a skeleton needs to have its
 * parameters. Lengths, patterns and other rules of a schema are not in a type, so `schema` stays the source of those.
 */

const DEEPEST = 4;

export class BloodTypes {
  readonly #app: App;
  readonly #names = new NameRegistry();
  readonly #structs = new Map<string, string>();

  constructor(app: App) {
    this.#app = app;
  }

  /** The definitions that the types which were asked for need. */
  declarations(): readonly string[] {
    return [...this.#structs.values()];
  }

  /** Undefined when nothing here has an exact counterpart; then somebody names it in `types`. */
  of(type: ts.Type, hint: string, written?: string, depth = 0): string | undefined {
    const { checker, config } = this.#app;

    const named = [written, type.aliasSymbol?.name, type.getSymbol()?.name].find(
      (name) => name !== undefined && config.types[name] !== undefined,
    );

    if (named !== undefined) return config.types[named];
    const present = checker.getNonNullableType(type);

    if (present !== type) {
      const inner = this.of(
        present,
        hint,
        written?.replace(/\s*\|\s*(?:undefined|null)/gu, ""),
        depth,
      );

      return inner === undefined ? undefined : `Option<${inner}>`;
    }

    const flags = type.isUnion() ? type.types.map((one) => one.flags) : [type.flags];
    const isEvery = (kind: ts.TypeFlags) => flags.every((one) => (one & kind) !== 0);

    if (isEvery(ts.TypeFlags.StringLike)) return "str";

    if (isEvery(ts.TypeFlags.NumberLike)) return "f64";

    if (isEvery(ts.TypeFlags.BooleanLike)) return "bool";

    if (depth >= DEEPEST) return undefined;

    if (checker.isArrayType(type)) {
      // SAFETY: `isArrayType` holds only for a reference to `Array<T>` or `ReadonlyArray<T>`.
      const [item] = checker.getTypeArguments(type as ts.TypeReference);
      const inner = item && this.of(item, `${hint} item`, undefined, depth + 1);

      return inner === undefined ? undefined : `Vec<${inner}>`;
    }

    return this.#struct(type, hint, depth);
  }

  #struct(type: ts.Type, hint: string, depth: number): string | undefined {
    const { checker } = this.#app;
    const properties = type.getProperties();

    const isPlain =
      (type.flags & ts.TypeFlags.Object) !== 0 &&
      properties.length > 0 &&
      type.getCallSignatures().length === 0 &&
      properties.every(
        ({ valueDeclaration }) =>
          valueDeclaration !== undefined && ts.isPropertySignature(valueDeclaration),
      );

    if (isPlain === false) return undefined;
    const fields: string[] = [];

    for (const property of properties) {
      const declared = property.valueDeclaration;

      if (declared === undefined) return undefined;
      const own = checker.getTypeOfSymbolAtLocation(property, declared);
      const inner = this.of(own, `${hint} ${property.name}`, undefined, depth + 1);

      if (inner === undefined) return undefined;
      fields.push(`    pub ${identifier(snake(property.name))}: ${inner},`);
    }

    const body = `{\n${fields.join("\n")}\n}`;
    const name = this.#names.claim([pascal(type.aliasSymbol?.name ?? hint)], body);
    this.#structs.set(name, `pub struct ${name} ${body}`);

    return name;
  }
}
