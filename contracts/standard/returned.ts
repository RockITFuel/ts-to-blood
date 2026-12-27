import {
  ElementFlags,
  SymbolFlags,
  TypeFlags,
  type Checker,
  type Symbol,
  type Type,
} from "typescript/sync";
import { MARK, MOMENT, NOT_SAID, type Loss, type MarkKind } from "./loss.ts";

/**
 * The type that a handler returns as a JSON Schema of what the client gets, for a contract that
 * declares no output. `reader.ts` reads it as it does the JSON Schema of a library, so there is one
 * reader. What the checker cannot tell, or what does not survive as JSON, is a loss at its place and
 * never a guess: Blood would send something else than TypeScript.
 *
 * What each value becomes is what oRPC sends (`StandardRPCJsonSerializer`, and the OpenAPI one
 * beside it): a `Date` is a text in UTC, `undefined` under a key leaves the key out, and `undefined`
 * in a list is `null`. A `NaN` or a `Date` without a time is `null` too, which no type says.
 */
export interface JsonSchema {
  readonly pattern?: string;
  readonly type?: "string" | "number" | "boolean" | "null" | "array" | "object";
  readonly const?: string | number | boolean;
  readonly not?: JsonSchema;
  readonly anyOf?: readonly JsonSchema[];
  readonly items?: JsonSchema | false;
  readonly prefixItems?: readonly JsonSchema[];
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly properties?: { readonly [name: string]: JsonSchema };
  readonly required?: readonly string[];
  readonly additionalProperties?: JsonSchema | false;
  readonly [MOMENT]?: true;
  readonly [MARK]?: MarkKind;
  readonly [NOT_SAID]?: readonly Loss[];
}

/** What a key or an item holds beside `undefined`, and whether `undefined` was there. */
interface Held {
  readonly schema: JsonSchema;
  readonly isLeftOut: boolean;
}

/** A type of TypeScript can go on for ever, and one of a table is used in many places. */
const MOST_NODES = 20_000;

const lost = (code: string, does: string): JsonSchema => ({ [NOT_SAID]: [{ code, does }] });

const has = (type: Type, flags: TypeFlags) => (type.flags & flags) !== 0;

const isFromLibrary = (symbol: Symbol | undefined) =>
  symbol !== undefined &&
  symbol.declarations.some(({ path }) => /\/lib\.[\w.]+\.d\.ts$/u.test(path));

/** Classes that the client does not get as a plain object. */
const isClass = (symbol: Symbol | undefined) =>
  symbol !== undefined && (symbol.flags & SymbolFlags.Class) !== 0;

export class ReturnedTypes {
  private readonly known = new Map<number, JsonSchema>();
  private readonly open = new Set<number>();
  private readonly checker: Checker;
  private count = 0;

  // Node runs this file as it is, and it has no parameters that are properties.
  constructor(checker: Checker) {
    this.checker = checker;
  }

  /** The JSON Schema of a type; `undefined` when it holds no value at all, as of a handler that returns nothing. */
  schemaOf(type: Type): JsonSchema | undefined {
    this.count = 0;

    return has(type, TypeFlags.Void | TypeFlags.Undefined) ? undefined : this.at(type);
  }

  private at(type: Type): JsonSchema {
    const before = this.known.get(type.id);

    if (before !== undefined) return before;

    if (this.open.has(type.id)) return lost("recursive-type", this.checker.typeToString(type));
    this.count += 1;

    if (this.count > MOST_NODES) return lost("type-too-large", this.checker.typeToString(type));
    this.open.add(type.id);
    const made = this.fresh(type);
    this.open.delete(type.id);
    this.known.set(type.id, made);

    return made;
  }

  private fresh(type: Type): JsonSchema {
    if (type.isErrorType()) return lost("unresolved-type", "the checker does not find this type");

    if (has(type, TypeFlags.Any)) return lost("any", "the checker cannot tell what it is");

    if (has(type, TypeFlags.Unknown)) return lost("unknown", "the checker cannot tell what it is");

    if (has(type, TypeFlags.Never)) return { not: {} };

    if (has(type, TypeFlags.Null)) return { type: "null" };

    if (type.isStringLiteralType() || type.isNumberLiteralType() || type.isBooleanLiteralType())
      return { const: type.value };

    if (has(type, TypeFlags.StringLike)) return { type: "string" };

    if (has(type, TypeFlags.NumberLike)) return { type: "number" };

    if (has(type, TypeFlags.BooleanLike) && type.isUnionType() === false)
      return { type: "boolean" };

    if (has(type, TypeFlags.BigIntLike))
      return { type: "string", pattern: "^-?\\d+$", [MARK]: "bigint" };

    if (has(type, TypeFlags.Void | TypeFlags.Undefined))
      return lost("undefined-value", "is undefined as a whole, which JSON does not have");

    if (has(type, TypeFlags.ESSymbolLike)) return lost("symbol", "is not sent");

    if (type.isUnionType()) return this.union(type.getTypes());

    if (type.isIntersectionType()) return this.intersection(type);

    if (type.isTypeParameter() || type.isObjectType() === false)
      return lost("open-type", this.checker.typeToString(type));

    return this.object(type);
  }

  /** A brand is a text or a number with a mark that is not there when it runs. */
  private intersection(type: Type): JsonSchema {
    const parts = type.isIntersectionType() ? type.getTypes() : [];
    const plain = parts.find((part) => has(part, TypeFlags.StringLike | TypeFlags.NumberLike));

    return plain === undefined ? this.object(type) : this.at(plain);
  }

  private union(types: readonly Type[]): JsonSchema {
    const values = types.filter(
      (type) => has(type, TypeFlags.Undefined | TypeFlags.Void) === false,
    );

    if (values.length < types.length)
      return lost("undefined-value", "can be undefined as a whole, which JSON does not have");
    const flags = values.filter((type) => has(type, TypeFlags.BooleanLiteral));

    const others = values.filter(
      (type) => flags.length < 2 || has(type, TypeFlags.BooleanLiteral) === false,
    );

    const members: readonly JsonSchema[] = others.map((type) => this.at(type));

    const all: readonly JsonSchema[] =
      flags.length < 2 ? members : [...members, { type: "boolean" }];

    const [only] = all;

    return all.length === 1 && only !== undefined ? only : { anyOf: all };
  }

  /** The type without `undefined`, and whether it was there. */
  private withoutUndefined(type: Type): Held {
    const parts = type.isUnionType() ? type.getTypes() : [type];

    const values = parts.filter(
      (part) => has(part, TypeFlags.Undefined | TypeFlags.Void) === false,
    );

    if (values.length === parts.length) return { schema: this.at(type), isLeftOut: false };

    return { schema: values.length === 0 ? { not: {} } : this.union(values), isLeftOut: true };
  }

  private item(type: Type): JsonSchema {
    const { schema, isLeftOut } = this.withoutUndefined(type);

    // A list has no key to leave out: `undefined` in it is sent as `null`.
    return isLeftOut ? { anyOf: [schema, { type: "null", [MARK]: "undefined" }] } : schema;
  }

  private object(type: Type): JsonSchema {
    const symbol = type.getSymbol();

    if (type.isTupleType()) {
      const items = this.checker.getTypeArguments(type);

      return type.getTarget().elementFlags.some((flag) => flag !== ElementFlags.Required)
        ? lost("open-tuple", this.checker.typeToString(type))
        : {
            type: "array",
            prefixItems: items.map((item) => this.item(item)),
            items: false,
            minItems: items.length,
            maxItems: items.length,
          };
    }

    if (this.checker.isArrayType(type) && type.isTypeReference()) {
      const [item] = this.checker.getTypeArguments(type);

      return item === undefined
        ? lost("open-type", this.checker.typeToString(type))
        : { type: "array", items: this.item(item) };
    }

    if (isFromLibrary(symbol) && symbol?.name === "Date")
      return { type: "string", [MOMENT]: true, [MARK]: "date" };

    if (isFromLibrary(symbol) && symbol?.name === "Set" && type.isTypeReference()) {
      const [item] = this.checker.getTypeArguments(type);

      if (item !== undefined) return { type: "array", items: this.item(item), [MARK]: "set" };
    }

    if (type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0)
      return lost("function", "is not sent");

    if (isClass(symbol) || (isFromLibrary(symbol) && isRecord(symbol) === false))
      return lost("class", this.checker.typeToString(type));

    return this.struct(type);
  }

  private struct(type: Type): JsonSchema {
    const properties = type.getProperties();
    const [index, ...more] = type.getIndexInfos();

    if (index !== undefined) {
      if (more.length > 0 || properties.length > 0)
        return lost("other-keys-of-a-type", this.checker.typeToString(type));

      // An open table that has no value under a key does not send the key.
      return {
        type: "object",
        additionalProperties: this.withoutUndefined(index.valueType).schema,
      };
    }

    const fields = properties.map((property) => {
      const { schema, isLeftOut } = this.withoutUndefined(this.checker.getTypeOfSymbol(property));
      const isOptional = isLeftOut || (property.flags & SymbolFlags.Optional) !== 0;

      return { name: property.name, schema, isOptional };
    });

    return {
      type: "object",
      properties: Object.fromEntries(fields.map(({ name, schema }) => [name, schema])),
      required: fields.flatMap(({ name, isOptional }) => (isOptional ? [] : [name])),
      additionalProperties: false,
    };
  }
}

/** `Record`, `Pick` and the like are made by the library, and are plain objects. */
const isRecord = (symbol: Symbol | undefined) =>
  symbol !== undefined && (symbol.flags & (SymbolFlags.TypeLiteral | SymbolFlags.TypeAlias)) !== 0;
