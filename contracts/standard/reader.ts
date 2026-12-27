import { Match, Predicate, type Schema } from "effect";
import { float } from "../core/blood-text.ts";
import {
  namePatterns,
  ruleSignature,
  signatureOf,
  type BloodType,
  type Condition,
  type Field,
  type Literal,
  type NamedType,
} from "../core/blood-type.ts";
import { isJsonList, isJsonObject } from "../core/json-value.ts";
import { patternTable, UnsupportedPattern } from "../core/pattern-table.ts";
import { planned, refuse, under, type Planned, type Problem } from "../core/planned.ts";
import * as conditions from "./conditions.ts";
import { MARK, MOMENT, NOT_SAID } from "./loss.ts";
import { isIdentifier, NameRegistry, pascal } from "./names.ts";
import { lossesOf } from "./not-said.ts";

type Json = Schema.Json;

type Node = Schema.JsonObject;

/** Words that say nothing about which values are taken. `format` stands beside its pattern. */
const REMARKS: ReadonlySet<string> = new Set([
  "$schema",
  "$id",
  "$defs",
  "$comment",
  "title",
  "description",
  "examples",
  "deprecated",
  "readOnly",
  "writeOnly",
  "default",
  MARK,
  NOT_SAID,
]);

/** Formats that are only told by their name are refused; with a pattern beside it the pattern counts. */
const FORMAT = "format";

const isOneText = (type: BloodType) =>
  type.kind === "text" || (type.kind === "checked" && type.rule.base.kind === "text");

const typesOf = (node: Node): readonly Json[] | undefined => {
  if (node["type"] === undefined) return undefined;

  return isJsonList(node["type"]) ? node["type"] : [node["type"]];
};

const isNull = (node: Json) =>
  isJsonObject(node) && (node["type"] === "null" || ("const" in node && node["const"] === null));

const kindOf = (value: Json) => {
  if (Predicate.isString(value)) return "text";

  if (Predicate.isNumber(value)) return "number";

  return Predicate.isBoolean(value) ? "flag" : "other";
};

/** `null` and nothing else: the one value of a nullable that can hold no other. */
const NULL_ALONE = planned({ kind: "nullable", item: { kind: "never" } });

/** `null` as well; any JSON has it already. */
const orNull = (inner: Planned): Planned =>
  inner.type === undefined || inner.type.kind === "nullable" || inner.type.kind === "json"
    ? inner
    : { ...inner, type: { kind: "nullable", item: inner.type } };

/** Every loss at this place refuses the type: a value would be taken that TypeScript refuses or changes. */
const refuseLosses = (node: Node, inner: Planned): Planned => {
  const problems = lossesOf(node[NOT_SAID]).map(({ code, does }): Problem => ({
    field: "",
    reason: code,
    detail: does,
  }));

  return problems.length === 0
    ? inner
    : { type: undefined, problems: [...problems, ...inner.problems] };
};

/**
 * A JSON Schema (2020-12, as `~standard.jsonSchema` gives it) as a Blood type that takes the same
 * JSON. It knows no schema library. A word it does not know is refused with its place: a word that
 * is passed over is a check that is lost.
 */
export class StandardReader {
  private readonly open = new Set<string>();

  constructor(
    private readonly root: Json,
    private readonly side: "input" | "output",
    private readonly names: NameRegistry,
  ) {}

  read(place: string): Planned {
    return this.at(this.root, place);
  }

  private at(node: Json, place: string): Planned {
    if (node === true) return planned({ kind: "json" });

    if (node === false) return planned({ kind: "never" });

    if (isJsonObject(node) === false) return refuse("no JSON Schema", JSON.stringify(node));

    return refuseLosses(node, this.whole(node, place));
  }

  private whole(node: Node, place: string): Planned {
    const words = Object.keys(node).filter((word) => REMARKS.has(word) === false);
    const has = (word: string) => words.includes(word);

    if (words.length === 0) return planned({ kind: "json" });

    if (has("$ref")) return only(words, ["$ref"]) ?? this.reference(node["$ref"], place);

    if (has("not"))
      return isJsonObject(node["not"] ?? null) && JSON.stringify(node["not"]) === "{}"
        ? (only(words, ["not"]) ?? planned({ kind: "never" }))
        : refuse("the word not", JSON.stringify(node["not"]));

    if (has("const"))
      return only(words, ["const", "type"]) ?? this.literals([node["const"] ?? null], place);

    if (has("enum"))
      return only(words, ["enum", "type"]) ?? this.literals(listOf(node["enum"]), place);

    if (has("anyOf")) return only(words, ["anyOf"]) ?? this.union(listOf(node["anyOf"]), place);

    if (has("oneOf"))
      return only(words, ["oneOf"]) ?? this.exactlyOne(listOf(node["oneOf"]), place);

    return this.typed(node, words, place);
  }

  private typed(node: Node, words: readonly string[], place: string): Planned {
    const types = typesOf(node);

    if (types === undefined)
      return words.includes("allOf")
        ? refuse("an intersection", "it has to be all of these at once")
        : refuse("a schema without a type", words.join(", "));

    if (types.length > 1) {
      const plain = types.filter((type) => type !== "null");

      const inner = this.union(
        plain.map((type) => ({ ...node, type, [NOT_SAID]: [] })),
        place,
      );

      return plain.length < types.length ? orNull(inner) : inner;
    }

    return Match.value(types[0]).pipe(
      Match.when("string", () => this.text(node, words, place)),
      Match.whenOr("number", "integer", () => this.number(node, words, place)),
      Match.when("boolean", () => only(words, ["type"]) ?? planned({ kind: "flag" })),
      Match.when("null", () => only(words, ["type"]) ?? NULL_ALONE),
      Match.when("array", () => this.list(node, words, place)),
      Match.when("object", () => this.object(node, words, place)),
      Match.orElse((type) => refuse("a type of its own", JSON.stringify(type ?? null))),
    );
  }

  private reference(target: Json | undefined, place: string): Planned {
    const path = Predicate.isString(target) ? target : "";

    if (path.startsWith("#") === false) return refuse("a reference outside the schema", path);

    if (this.open.has(path) || path === "#") return refuse("a recursive type", path);

    const found = path
      .slice(2)
      .split("/")
      .map((step) => decodeURIComponent(step).replaceAll("~1", "/").replaceAll("~0", "~"))
      .reduce<Json | undefined>(
        (at, step) => (at !== undefined && isJsonObject(at) ? at[step] : undefined),
        this.root,
      );

    if (found === undefined) return refuse("a reference to nothing", path);
    this.open.add(path);
    const result = this.at(found, pascal(path.split("/").at(-1) ?? place) || place);
    this.open.delete(path);

    return result;
  }

  private text(node: Node, words: readonly string[], place: string): Planned {
    if (node[MOMENT] === true) return only(words, ["type", MOMENT]) ?? planned({ kind: "instant" });

    const more = listOf(node["allOf"]);

    // Two patterns on one text stand under `allOf`, for a schema has the word only once.
    const all = [node, ...more.flatMap((one) => (isJsonObject(one) ? [one] : []))];

    const strange =
      only(words, ["type", "minLength", "maxLength", "pattern", FORMAT, "allOf"]) ??
      more
        .map((one) =>
          isJsonObject(one)
            ? only(Object.keys(one), ["type", "minLength", "maxLength", "pattern", FORMAT])
            : refuse("no JSON Schema", JSON.stringify(one)),
        )
        .find((one) => one !== undefined);

    if (strange !== undefined) return strange;

    const nameless = all.find((one) => FORMAT in one && "pattern" in one === false);

    if (nameless !== undefined)
      return refuse("a format without its pattern", String(nameless[FORMAT]));

    const problems: Problem[] = [];

    const lengths = all.flatMap((one) =>
      numberAt(one, "minLength")
        .map(conditions.minCharacters)
        .concat(numberAt(one, "maxLength").map(conditions.maxCharacters)),
    );

    const patterns = all
      .flatMap((one) => textAt(one, "pattern"))
      .flatMap((source): readonly Condition[] => {
        const pattern = readPattern(source);

        if ("problem" in pattern === false) return [pattern];
        problems.push(pattern.problem);

        return [];
      });

    return problems.length > 0
      ? { type: undefined, problems }
      : this.checked({ kind: "text" }, [...lengths, ...patterns], place);
  }

  private number(node: Node, words: readonly string[], place: string): Planned {
    const isWhole = node["type"] === "integer";

    const strange = only(words, [
      "type",
      "minimum",
      "maximum",
      "exclusiveMinimum",
      "exclusiveMaximum",
      "multipleOf",
    ]);

    if (strange !== undefined) return strange;
    const [divisor] = numberAt(node, "multipleOf");

    if (divisor !== undefined && (Number.isInteger(divisor) && divisor > 0 && isWhole) === false)
      return refuse("a multiple of a number that is not whole", String(divisor));

    // The bounds of a safe integer are what `wire.is_integer` asks already.
    const own = (bound: number) =>
      isWhole === false || Math.abs(bound) !== Number.MAX_SAFE_INTEGER ? [bound] : [];

    return this.checked(
      { kind: "number" },
      [
        ...(isWhole ? [conditions.isWhole] : []),
        ...numberAt(node, "minimum").flatMap(own).map(conditions.minimum),
        ...numberAt(node, "maximum").flatMap(own).map(conditions.maximum),
        ...numberAt(node, "exclusiveMinimum").map(conditions.above),
        ...numberAt(node, "exclusiveMaximum").map(conditions.below),
        ...(divisor === undefined ? [] : [conditions.isMultipleOf(divisor)]),
      ],
      place,
    );
  }

  private list(node: Node, words: readonly string[], place: string): Planned {
    const strange = only(words, ["type", "items", "prefixItems", "minItems", "maxItems"]);

    if (strange !== undefined) return strange;

    if ("prefixItems" in node) return this.tuple(node, place);
    const inner = this.at(node["items"] ?? true, `${place}Item`);
    const problems = under("[]", inner.problems);

    if (inner.type === undefined) return { type: undefined, problems };

    return this.checked(
      { kind: "list", item: inner.type },
      [
        ...numberAt(node, "minItems").map(conditions.minItems),
        ...numberAt(node, "maxItems").map(conditions.maxItems),
      ],
      `${place}List`,
    );
  }

  /** Items of one type, always as many of them, are a list of that length. */
  private tuple(node: Node, place: string): Planned {
    const parts = listOf(node["prefixItems"]);
    const count = parts.length;

    if (node["minItems"] !== count || (node["items"] !== false && node["maxItems"] !== count))
      return refuse("a tuple with more to it");
    const items = parts.map((item) => this.at(item, `${place}Item`));
    const problems = items.flatMap((item, index) => under(`[${index}]`, item.problems));
    const types = items.flatMap(({ type }) => (type === undefined ? [] : [type]));
    const [first] = types;

    if (problems.length > 0) return { type: undefined, problems };

    return first === undefined || new Set(types.map(signatureOf)).size > 1
      ? refuse("a tuple of different types")
      : this.checked({ kind: "list", item: first }, [conditions.hasItems(count)], `${place}Tuple`);
  }

  private object(node: Node, words: readonly string[], place: string): Planned {
    const strange = only(words, [
      "type",
      "properties",
      "required",
      "additionalProperties",
      "propertyNames",
    ]);

    if (strange !== undefined) return strange;
    const properties = isJsonObject(node["properties"] ?? null) ? node["properties"] : undefined;
    const others = node["additionalProperties"];
    const entries = Object.entries(isJsonObject(properties ?? null) ? (properties ?? {}) : {});

    if (entries.length === 0 && others !== undefined && Predicate.isBoolean(others) === false)
      return this.record(node, others, place);

    // An output holds no other keys. An input with them is refused as a whole, and Blood reads past them.
    if (others === false && this.side === "input") return refuse("other keys are refused");

    if (node["propertyNames"] !== undefined) return refuse("a rule on the keys of an object");

    // Any object at all: whether its keys are kept or dropped the schema does not say.
    if (properties === undefined && others !== false) return refuse("an object that names no keys");

    if (entries.length === 0) return planned({ kind: "empty" });
    const isOpen = others !== undefined && JSON.stringify(others) === "{}";

    if (isOpen === false && others !== undefined && isJsonObject(others))
      return refuse("an object with other keys of one type");

    return this.struct(entries, new Set(listOf(node["required"])), isOpen, place);
  }

  private struct(
    entries: readonly (readonly [string, Json])[],
    required: ReadonlySet<Json>,
    isOpen: boolean,
    place: string,
  ): Planned {
    const taken = new Set<string>();

    const fields = entries.map(([name, node]) => {
      const member = isIdentifier(name) ? name : name.replaceAll(/[^A-Za-z0-9]+/gu, "_");

      const own = { name, member, default: undefined };

      if (isIdentifier(member) === false || taken.has(member))
        return { ...refuse("a key that gives no name of its own", name), ...own };
      taken.add(member);
      const inner = this.at(node, `${place}${pascal(name)}`);

      if (inner.type === undefined || required.has(name)) return { ...inner, ...own };

      const given = isJsonObject(node) ? node["default"] : undefined;

      return given === undefined || this.side === "output"
        ? { ...inner, ...own, type: { kind: "optional", item: inner.type } as const }
        : { ...inner, ...own, default: JSON.stringify(given) };
    });

    const problems = fields.flatMap(({ name, problems: own }) => under(name, own));

    if (isOpen && taken.has("other_keys")) return refuse("a key with the name of the other keys");

    if (problems.length > 0) return { type: undefined, problems };

    const complete = fields.flatMap(({ name, member, type, default: given }): readonly Field[] =>
      type === undefined ? [] : [{ name, member, type, default: given }],
    );

    return this.named(
      { kind: "struct", name: "", fields: complete, rest: isOpen ? "other_keys" : undefined },
      place,
    );
  }

  private record(node: Node, value: Json, place: string): Planned {
    const keys = node["propertyNames"];

    // What a library does with a key that breaks the rule (leave it out, refuse) the schema does not say.
    if (keys !== undefined && JSON.stringify(keys) !== '{"type":"string"}')
      return refuse("a record with a rule on its keys", JSON.stringify(keys));
    const inner = this.at(value, `${place}Value`);

    return inner.type === undefined
      ? { type: undefined, problems: under("[key]", inner.problems) }
      : planned({ kind: "record", item: inner.type });
  }

  /** One member at most: only where a tag says which one, a value cannot be two of them. */
  private exactlyOne(members: readonly Json[], place: string): Planned {
    const plain = members.filter((member) => isNull(member) === false);

    return plain.length < 2 || this.tagOf(plain) !== undefined
      ? this.union(members, place)
      : refuse("a union that takes exactly one member");
  }

  private union(members: readonly Json[], place: string): Planned {
    const all = members.flatMap((member) =>
      isJsonObject(member) && Object.keys(member).join() === "anyOf"
        ? listOf(member["anyOf"])
        : [member],
    );

    const plain = all.filter((member) => isNull(member) === false);
    const [first] = plain;

    if (first === undefined) return NULL_ALONE;
    const inner = plain.length === 1 ? this.at(first, place) : this.members(plain, place);

    return plain.length < all.length ? orNull(inner) : inner;
  }

  private members(members: readonly Json[], place: string): Planned {
    const tag = this.tagOf(members);

    if (tag !== undefined) return this.tagged(tag, members, place);

    const texts = members.flatMap((member) => enumOf(member) ?? []);

    if (members.every((member) => enumOf(member) !== undefined)) return this.literals(texts, place);
    const plans = members.map((member, index) => this.at(member, `${place}Member${index + 1}`));

    const problems = plans.flatMap((plan, index) => under(`<${index + 1}>`, plan.problems));

    if (problems.length > 0) return { type: undefined, problems };
    const types = plans.flatMap(({ type }) => (type === undefined ? [] : [type]));

    return (
      this.anyText(members, types, place) ??
      this.named(
        {
          kind: "choice",
          name: "",
          members: types.map((type, index) => ({ variant: `Member${index + 1}`, type })),
        },
        place,
      )
    );
  }

  /** Texts of which one rule has to hold (`"" | an address`) are one text with a choice of rules. */
  private anyText(
    members: readonly Json[],
    types: readonly BloodType[],
    place: string,
  ): Planned | undefined {
    const of = types.flatMap((type, index): readonly (readonly Condition[])[] => {
      const literals = enumOf(members[index] ?? null);

      if (literals?.every(Predicate.isString) === true)
        return literals.map((text) => [conditions.isExactly(text)]);

      if (isOneText(type) === false) return [];

      return [type.kind === "checked" ? type.rule.conditions : []];
    });

    if (of.length < types.length) return undefined;

    // One of them takes every text, and so the union does.
    return of.some((all) => all.length === 0)
      ? planned({ kind: "text" })
      : this.checked({ kind: "text" }, [{ kind: "any", of }], place);
  }

  /** The key whose text tells the members apart: there in each of them, and never the same twice. */
  private tagOf(members: readonly Json[]) {
    const objects = members.map((member) => {
      const own = this.followed(member);
      const properties = own?.["properties"];

      return own !== undefined && properties !== undefined && isJsonObject(properties)
        ? { properties, required: listOf(own["required"]) }
        : undefined;
    });

    for (const name of Object.keys(objects[0]?.properties ?? {})) {
      const tags = objects.map((own) => {
        const found = own?.required.includes(name) === true ? own.properties[name] : undefined;
        const texts = found === undefined ? undefined : enumOf(found);

        return texts?.every(Predicate.isString) === true ? texts.map(String) : undefined;
      });

      const all = tags.flatMap((texts) => texts ?? []);

      if (tags.every((texts) => texts !== undefined) && new Set(all).size === all.length)
        return { name, tags };
    }

    return undefined;
  }

  private followed(node: Json): Node | undefined {
    if (isJsonObject(node) === false) return undefined;
    const target = node["$ref"];

    if (Predicate.isString(target) === false) return node;
    const defs = isJsonObject(this.root) ? this.root["$defs"] : undefined;
    const found = defs !== undefined && isJsonObject(defs) ? defs[target.slice(8)] : undefined;

    return found !== undefined && isJsonObject(found) ? found : undefined;
  }

  private tagged(
    tag: { readonly name: string; readonly tags: readonly (readonly string[] | undefined)[] },
    members: readonly Json[],
    place: string,
  ): Planned {
    const plans = members.map((member, index) => {
      const tags = tag.tags[index] ?? [];
      const variant = pascal(tags[0] ?? "").replace(/^(?=\d)/u, "N") || "Empty";

      return { tags, variant, ...this.at(member, `${place}${variant}`) };
    });

    const problems = plans.flatMap(({ tags, problems: own }) => under(`<${tags.join("|")}>`, own));

    if (problems.length > 0) return { type: undefined, problems };

    if (new Set(plans.map(({ variant }) => variant)).size !== plans.length)
      return refuse("two tags with one variant name");

    return this.named(
      {
        kind: "union",
        name: "",
        tag: tag.name,
        members: plans.flatMap(({ tags, variant, type }) =>
          type === undefined ? [] : [{ tags, variant, type }],
        ),
      },
      place,
    );
  }

  private literals(values: readonly Json[], place: string): Planned {
    if (values.includes(null)) {
      const others = values.filter((value) => value !== null);

      return others.length === 0 ? NULL_ALONE : orNull(this.literals(others, place));
    }

    const kinds = Map.groupBy(values, kindOf);

    if (kinds.has("other") || values.length === 0)
      return refuse("a fixed value that is no text, number or flag", JSON.stringify(values));

    // Texts, numbers and flags are never each other, so each kind can be read by itself.
    if (kinds.size > 1) {
      const parts = (["flag", "number", "text"] as const).flatMap((kind) => {
        const own = kinds.get(kind);

        return own === undefined ? [] : [{ variant: pascal(kind), own }];
      });

      return this.named(
        {
          kind: "choice",
          name: "",
          members: parts.flatMap(({ variant, own }) => {
            const { type } = this.literals(own, `${place}${variant}`);

            return type === undefined ? [] : [{ variant, type }];
          }),
        },
        place,
      );
    }

    if (kinds.has("text")) return this.texts([...new Set(values.map(String))], place);

    if (kinds.has("flag") && new Set(values).size === 2) return planned({ kind: "flag" });

    const written = values.map((value) =>
      Predicate.isNumber(value) ? float(value) : String(value),
    );

    return this.checked(
      { kind: kinds.has("number") ? "number" : "flag" },
      [conditions.isOneOf(written, values)],
      place,
    );
  }

  private texts(texts: readonly string[], place: string): Planned {
    const taken = new Set<string>();

    const literals = texts.map((text): Literal => {
      const base = isIdentifier(text) ? text : pascal(text).replace(/^(?=\d)/u, "N") || "Empty";
      let variant = base;

      for (let count = 2; taken.has(variant); count += 1) variant = `${base}${count}`;
      taken.add(variant);

      return { text, variant };
    });

    return this.named({ kind: "literals", name: "", literals }, place);
  }

  private checked(base: BloodType, all: readonly Condition[], place: string): Planned {
    if (all.length === 0) return planned(base);
    const name = this.names.claim([place], ruleSignature({ base, conditions: all }));

    return planned({
      kind: "checked",
      rule: { name, base, conditions: namePatterns(all, name) },
    });
  }

  private named(type: NamedType, place: string): Planned {
    const name = this.names.claim([place], signatureOf({ kind: "named", type }));

    return planned({ kind: "named", type: { ...type, name } });
  }
}

/** A refusal when there is a word beside those that this form knows. */
function only(words: readonly string[], known: readonly string[]): Planned | undefined {
  const strange = words.filter(
    (word) => known.includes(word) === false && REMARKS.has(word) === false,
  );

  return strange.length === 0
    ? undefined
    : refuse(`the word ${strange.join(", ")}`, `beside ${known.join(", ")}`);
}

const listOf = (value: Json | undefined): readonly Json[] =>
  value !== undefined && isJsonList(value) ? value : [];

const numberAt = (node: Node, word: string): readonly number[] => {
  const value = node[word];

  return Predicate.isNumber(value) ? [value] : [];
};

const textAt = (node: Node, word: string): readonly string[] => {
  const value = node[word];

  return Predicate.isString(value) ? [value] : [];
};

/** The fixed values of a node that says nothing else. */
function enumOf(node: Json): readonly Json[] | undefined {
  if (isJsonObject(node) === false || lossesOf(node[NOT_SAID]).length > 0) return undefined;
  const words = Object.keys(node).filter((word) => REMARKS.has(word) === false);

  if (only(words, ["type", "enum", "const"]) !== undefined) return undefined;

  if ("const" in node) return [node["const"] ?? null];

  return "enum" in node ? listOf(node["enum"]) : undefined;
}

/** JSON Schema has no flags: a library that had one says so as a loss. */
function readPattern(source: string): Condition | { readonly problem: Problem } {
  try {
    return {
      kind: "pattern",
      pattern: { name: "", source, flags: "", table: patternTable(source, "") },
    };
  } catch (cause) {
    if (cause instanceof UnsupportedPattern === false) throw cause;

    return {
      problem: {
        field: "",
        reason: "a pattern the table cannot hold",
        detail: `/${source}/: ${cause.message}`,
      },
    };
  }
}
