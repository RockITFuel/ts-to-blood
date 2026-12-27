import { Exit, Schema } from "effect";
import { signatureOf, type BloodType, type NamedType } from "../core/blood-type.ts";
import { isJsonList, isJsonObject } from "../core/json-value.ts";
import type { StandardSchema } from "./standard-schema.ts";
import { readAs, type Read } from "./takes.ts";

type Json = Schema.Json;

/** Values that decoders like to disagree about, whatever is asked of them. */
const ODD: readonly Json[] = [
  null,
  "",
  " ",
  "a",
  " a ",
  "A",
  "ab",
  "a".repeat(300),
  "x".repeat(20_000),
  "1",
  "true",
  "é😀",
  "2026-02-28",
  "2026-02-30",
  "2026-01-01T10:00:00Z",
  "2026-01-01T10:00:00+02:00",
  "Jane@Example.com",
  "https://example.com/a",
  "5f0c1a52-6a6e-4b0e-9d51-0a4d3b1f2c3d",
  "12:30",
  "a\nb",
  0,
  1,
  -1,
  2,
  10,
  1.5,
  1e6,
  9_007_199_254_740_992,
  true,
  false,
  [],
  ["a"],
  ["a", "a"],
  [1],
  {},
  { a: 1 },
];

export interface Difference {
  readonly at: string;
  readonly value: Json;
  readonly typescript: "refuses" | "takes" | "reads another value";
}

/** A value that the type takes; `undefined` when none of the odd ones does. */
function example(type: BloodType): Json | undefined {
  if (type.kind === "named") return exampleOfNamed(type.type);

  if (type.kind === "optional" || type.kind === "nullable") return example(type.item);

  if (type.kind === "list" || (type.kind === "checked" && type.rule.base.kind === "list")) {
    const list = type.kind === "checked" ? type.rule.base : type;
    const item = list.kind === "list" ? example(list.item) : undefined;

    // As many as the rule asks: the lengths that occur are small.
    return Array.from({ length: 12 }, (_, count) =>
      Array.from({ length: count === 0 && item !== undefined ? 1 : count }, () => item ?? null),
    ).find((value) => readAs(type, value) !== undefined);
  }

  if (type.kind === "record") {
    const item = example(type.item);

    return item === undefined ? {} : { a: item };
  }

  if (type.kind === "checked" && type.rule.base.kind === "text")
    return [...ODD, ..."0123456789".split("").map((digit) => digit.repeat(4))].find(
      (value) => readAs(type, value) !== undefined,
    );

  return [...ODD, ...Array.from({ length: 200 }, (_, count) => count)].find(
    (value) => value !== null && readAs(type, value) !== undefined,
  );
}

function exampleOfNamed(type: NamedType): Json | undefined {
  if (type.kind === "literals") return type.literals[0]?.text;

  if (type.kind !== "struct") {
    const [first] = type.members;

    return first === undefined ? undefined : example(first.type);
  }

  const values: Record<string, Json> = {};

  for (const { name, type: own } of type.fields) {
    const value = example(own);

    if (value !== undefined) values[name] = value;
    else if (own.kind !== "optional" && own.kind !== "never") return undefined;
  }

  return values;
}

/** Values on both sides of every number that the type asks about: lengths, counts and bounds. */
function around(type: BloodType): readonly Json[] {
  const bounds = new Set(
    [...signatureOf(type).matchAll(/(?:[<>]=? |chars\(x, )(-?\d+(?:\.\d+)?)/gu)].map(([, text]) =>
      Number(text),
    ),
  );

  return [...bounds].flatMap((bound) => {
    const near = [bound - 1, bound, bound + 1, bound + 0.5];
    const lengths = near.filter((one) => Number.isInteger(one) && one >= 0 && one <= 5000);

    return Array.of<Json>()
      .concat(near)
      .concat(lengths.flatMap((length) => ["a".repeat(length), "😀".repeat(length)]));
  });
}

/** The value with every place in it changed once: another value, or the key left out. */
function* changes(
  value: Json,
  at: string,
  odd: readonly Json[],
): Generator<readonly [at: string, value: Json]> {
  for (const one of odd) yield [at, one];

  if (isJsonList(value)) {
    yield [`${at}[]`, []];
    yield [`${at}[]`, [...value, ...value]];
    yield [`${at}[]`, Array.from({ length: 1001 }, () => value[0] ?? null)];
    const [first, ...rest] = value;

    if (first !== undefined)
      for (const [where, own] of changes(first, `${at}[]`, odd)) yield [where, [own, ...rest]];
  } else if (isJsonObject(value)) {
    yield [at, { ...value, another_key: 1 }];

    for (const [name, own] of Object.entries(value)) {
      const { [name]: _, ...without } = value;
      const place = at === "" ? name : `${at}.${name}`;

      yield [place, without];

      for (const [where, changed] of changes(own, place, odd))
        yield [where, { ...value, [name]: changed }];
    }
  }
}

const readJsonValue = Schema.decodeUnknownExit(Schema.Json);

/** The same value whatever order its keys have; a key with `undefined` is no key in JSON. */
const same = (value: Json): string =>
  JSON.stringify(value, (_, own: Json) =>
    isJsonObject(own)
      ? Object.fromEntries(Object.entries(own).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      : own,
  );

export interface Question {
  /** The place that was changed; empty for the value itself. */
  readonly at: string;
  readonly value: Json;
}

/** A value that the type takes as far as one is found, and that value with one thing changed. */
export function questionsFor(type: BloodType): readonly Question[] {
  const start = example(type);
  const odd = ODD.concat(around(type));

  return Array.of<Question>()
    .concat(start === undefined ? [] : [{ at: "", value: start }])
    .concat([...changes(start ?? null, "", odd)].map(([at, value]) => ({ at, value })));
}

export interface Comparison {
  readonly asked: number;
  /** How many of them TypeScript takes: with none of them nothing is known. */
  readonly taken: number;
  readonly differences: readonly Difference[];
}

/** Holds the answers of Blood against those of the decoder of TypeScript. */
export async function compareAnswers(
  schema: StandardSchema,
  questions: readonly Question[],
  answers: readonly Read[],
): Promise<Comparison> {
  if (questions.length !== answers.length)
    throw new Error(`${answers.length} answers to ${questions.length} questions`);
  const theirs = await Promise.all(questions.map(({ value }) => validate(schema, value)));

  const differences = questions.flatMap(({ at, value }, index): readonly Difference[] => {
    const own = theirs[index];
    const ours = answers[index];

    if (own === undefined || own.issues !== undefined)
      return ours === undefined ? [] : [{ at, value, typescript: "refuses" }];

    if (ours === undefined) return [{ at, value, typescript: "takes" }];
    const read = readJsonValue(JSON.parse(JSON.stringify(own.value) ?? "null"));

    return Exit.isSuccess(read) && same(read.value) === same(ours.value)
      ? []
      : [{ at, value, typescript: "reads another value" }];
  });

  return {
    asked: questions.length,
    taken: theirs.filter(({ issues }) => issues === undefined).length,
    differences,
  };
}

const validate = async (schema: StandardSchema, value: Json) => schema["~standard"].validate(value);

/**
 * Asks the decoder of TypeScript and the Blood type the same questions. It finds the losses that no
 * adapter lists, for every library: a value that one takes and the other refuses, or that they read
 * as something else. No difference is no proof: it asks some values, not all.
 */
export function probe(schema: StandardSchema, type: BloodType): Promise<Comparison> {
  const questions = questionsFor(type);

  return compareAnswers(
    schema,
    questions,
    questions.map(({ value }) => readAs(type, value)),
  );
}
