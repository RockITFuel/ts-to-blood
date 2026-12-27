/**
 * What the converter knows about a type before it prints any Blood: one value per wire type, made
 * from the Effect schema and complete before the first file is written.
 */
import type { Schema } from "effect";
import type { PatternTable } from "./pattern-table.ts";

export type BloodType =
  | {
      readonly kind:
        | "text"
        | "number"
        | "flag"
        | "instant"
        | "json"
        | "empty"
        /** A text whose spaces at both ends are cut off while it is read (`Schema.Trim`). */
        | "trimmed"
        /** A moment that says its time zone, in an input (`ZonedTimestamp`). */
        | "zoned"
        /** No value at all (`Schema.Never`): a key that has to be left out. */
        | "never";
    }
  | { readonly kind: "list" | "nullable" | "optional"; readonly item: BloodType }
  | {
      readonly kind: "record";
      readonly item: BloodType;
      /** Effect leaves out an entry whose key breaks this rule, and does not look at its value. */
      readonly keys?: Rule | undefined;
    }
  | { readonly kind: "checked"; readonly rule: Rule }
  | { readonly kind: "named"; readonly type: NamedType };

/** One condition of a rule. */
export type Condition =
  | {
      readonly kind: "blood";
      /** The condition with the value's name filled in. */
      readonly blood: (value: string) => string;
      /**
       * Blood can prove that it ends, and the framework's derivers know it by name: it can be the
       * rule of a refined `str`.
       */
      readonly refines: boolean;
      /**
       * The same condition in JavaScript, where a type is held against the decoder it was made from
       * without a Blood program (`standard/takes.ts`).
       */
      readonly holds?: ((value: Schema.Json) => boolean) | undefined;
    }
  | { readonly kind: "pattern"; readonly pattern: Pattern }
  /** One of these holds, each of them a list of conditions. */
  | { readonly kind: "any"; readonly of: readonly (readonly Condition[])[] };

/** A pattern that becomes a table of its own. */
export interface Pattern {
  /** The name of the table; given when the rule gets its name. */
  readonly name: string;
  readonly source: string;
  readonly flags: string;
  /** Made while planning, so a pattern without a table is refused before anything is printed. */
  readonly table: PatternTable;
}

/** A value with checks: a refined `str` or a `wire.Checked` (`isRefined`). */
export interface Rule {
  readonly name: string;
  readonly base: BloodType;
  readonly conditions: readonly Condition[];
}

/** Whether a struct's field holds the rule as a refined `str`; every other place is a `wire.Checked`. */
export const isRefined = ({ base, conditions }: Rule) =>
  base.kind === "text" &&
  conditions.every((condition) => condition.kind === "blood" && condition.refines);

export const patternsOf = (conditions: readonly Condition[]): readonly Pattern[] =>
  conditions.flatMap((condition) => {
    if (condition.kind === "pattern") return [condition.pattern];

    return condition.kind === "any" ? condition.of.flatMap(patternsOf) : [];
  });

/** The conditions with every pattern named after the rule. */
export function namePatterns(conditions: readonly Condition[], rule: string): readonly Condition[] {
  let count = 0;

  const named = (condition: Condition): Condition => {
    if (condition.kind === "any")
      return { ...condition, of: condition.of.map((all) => all.map(named)) };

    if (condition.kind === "blood") return condition;
    count += 1;

    return {
      ...condition,
      pattern: { ...condition.pattern, name: count === 1 ? rule : `${rule}${count}` },
    };
  };

  return conditions.map(named);
}

/** The conditions as one Blood expression; `pattern` says how a pattern is asked. */
export const conditionText = (
  conditions: readonly Condition[],
  value: string,
  pattern: (pattern: Pattern) => string,
): string =>
  conditions
    .map((condition) => {
      if (condition.kind === "blood") return condition.blood(value);

      if (condition.kind === "pattern") return pattern(condition.pattern);

      return `(${condition.of.map((all) => conditionText(all, value, pattern)).join(" || ")})`;
    })
    .join(" && ");

export interface Field {
  /** The key on the wire. */
  readonly name: string;
  /** The Blood field: the same name, unless the key is no identifier. */
  readonly member: string;
  readonly type: BloodType;
  /** What a key that is left out reads as, as JSON (`Schema.withDecodingDefaultKey`). */
  readonly default?: string | undefined;
}

export interface Literal {
  readonly text: string;
  readonly variant: string;
  /** Of a message key: the sentence it stands for, and whether the app's catalogs have the key. */
  readonly sentence?: string;
  readonly isInCatalog?: boolean;
}

export type NamedType =
  | {
      readonly kind: "struct";
      readonly name: string;
      readonly fields: readonly Field[];
      /** The Blood field that holds every other key, with any JSON (`Schema.StructWithRest`). */
      readonly rest?: string | undefined;
      /** It is an error of an operation: its status, the sentence of TypeScript and the `data.reason`. */
      readonly error?: {
        readonly status: number;
        readonly says: string;
        readonly reason: string | undefined;
      };
    }
  | {
      readonly kind: "literals";
      readonly name: string;
      readonly literals: readonly Literal[];
      /** The message keys of a group's errors. */
      readonly isMessages?: boolean;
    }
  | {
      readonly kind: "union";
      readonly name: string;
      readonly tag: string;
      readonly members: readonly {
        readonly variant: string;
        readonly tags: readonly string[];
        readonly type: BloodType;
      }[];
    }
  /** A union without a tag: the first member that takes the value is the value, as in Effect. */
  | {
      readonly kind: "choice";
      readonly name: string;
      readonly members: readonly { readonly variant: string; readonly type: BloodType }[];
    };

/** A schema form the converter does not map, and where it is. */
export interface Refusal {
  readonly procedure: string;
  readonly side: "input" | "output" | "error";
  /** `items[].startedAt`; empty for the input or output itself. */
  readonly field: string;
  readonly reason: string;
  /** What is particular to this place, such as a pattern; the ranking counts by `reason`. */
  readonly detail: string;
}

/** Every type below `type`, itself first. */
export function* typesIn(type: BloodType): Generator<BloodType> {
  yield type;

  if ("item" in type) yield* typesIn(type.item);

  if (type.kind === "checked") yield* typesIn(type.rule.base);

  if (type.kind === "record" && type.keys !== undefined) yield { kind: "checked", rule: type.keys };

  if (type.kind !== "named") return;

  if (type.type.kind === "struct") for (const field of type.type.fields) yield* typesIn(field.type);

  if (type.type.kind === "union" || type.type.kind === "choice")
    for (const member of type.type.members) yield* typesIn(member.type);
}

/** The same text for two types that read and write the same JSON, whatever they are called. */
export function signatureOf(type: BloodType): string {
  if (type.kind === "record" && type.keys !== undefined)
    return `record<${ruleSignature(type.keys)},${signatureOf(type.item)}>`;

  if ("item" in type) return `${type.kind}<${signatureOf(type.item)}>`;

  if (type.kind === "checked") return `checked<${ruleSignature(type.rule)}>`;

  if (type.kind !== "named") return type.kind;
  const named = type.type;

  if (named.kind === "struct")
    return `{${named.fields
      .map(
        (field) =>
          `${JSON.stringify(field.name)}${field.default === undefined ? "" : `=${field.default}`}:${signatureOf(field.type)}`,
      )
      .join()}${named.rest === undefined ? "" : ",..."}}`;

  if (named.kind === "choice")
    return `choice<${named.members.map((member) => signatureOf(member.type)).join("|")}>`;

  if (named.kind === "literals")
    return `literals<${named.literals.map(({ text }) => JSON.stringify(text)).join("|")}>`;

  return `union<${JSON.stringify(named.tag)}:${named.members
    .map(
      (member) =>
        `${member.tags.map((tag) => JSON.stringify(tag)).join("|")}=${signatureOf(member.type)}`,
    )
    .join()}>`;
}

export const ruleSignature = (rule: Omit<Rule, "name">): string =>
  `${signatureOf(rule.base)} where ${conditionText(rule.conditions, "x", ({ source, flags }) => `/${source}/${flags}`)}`;
