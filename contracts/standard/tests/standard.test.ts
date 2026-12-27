import { describe, expect, test } from "bun:test";
import type { Schema } from "effect";
import { z } from "zod";
import { answer } from "../../../cli/check/format.ts";
import { signatureOf } from "../../core/blood-type.ts";
import { findingsOf } from "../findings.ts";
import { NameRegistry } from "../names.ts";
import { probe } from "../probe.ts";
import { StandardReader } from "../reader.ts";
import { readStandard, type Side, type StandardSchema } from "../standard-schema.ts";
import { ZOD } from "../zod.ts";

const read = (schema: StandardSchema, side: Side = "input") =>
  readStandard(schema, side, { place: "Sample", names: new NameRegistry(), adapters: [ZOD] });

const reasonsOf = (schema: StandardSchema, side: Side = "input") =>
  read(schema, side).problems.map(({ field, reason }) => `${field}: ${reason}`);

/** Each of these is read whole, and answers every question as Zod does. */
const WHOLE = {
  text: z.string(),
  "text with bounds": z.string().min(2).max(5),
  "a pattern": z.string().regex(/^[a-z]+$/),
  "two patterns": z
    .string()
    .regex(/^[a-z]/)
    .regex(/b$/),
  uuid: z.uuid(),
  email: z.email(),
  "a date as text": z.iso.date(),
  "a moment as text": z.iso.datetime(),
  number: z.number(),
  "whole number": z.int().min(1).max(100),
  "a number above": z.number().gt(0).lt(9),
  multiple: z.int().multipleOf(5),
  flag: z.boolean(),
  "fixed texts": z.enum(["a", "b"]),
  "fixed values of two kinds": z.literal(["a", 1]),
  nullable: z.string().max(3).nullable(),
  list: z.array(z.string().min(1)).min(1).max(3),
  "a list of a fixed length": z.tuple([z.number(), z.number()]),
  "keys that may be left out": z.object({
    a: z.string().optional(),
    b: z.string().nullish(),
    c: z.number().default(3),
  }),
  "other keys left out": z.object({ a: z.string() }),
  "other keys kept": z.looseObject({ a: z.string() }),
  "a union with a tag": z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("a"), x: z.string() }),
    z.object({ kind: z.literal("b"), y: z.number() }),
  ]),
  "a union without a tag": z.union([z.object({ x: z.string() }), z.object({ y: z.number() })]),
  "a text or a number": z.union([z.string().max(2), z.number()]),
  record: z.record(z.string(), z.number()),
  "any JSON": z.object({ a: z.unknown() }),
  brand: z.string().brand("Id"),
} satisfies Readonly<Record<string, StandardSchema>>;

describe("what is read whole", () => {
  for (const [name, schema] of Object.entries(WHOLE))
    test(name, async () => {
      const { type, problems } = read(schema);
      expect(problems).toEqual([]);

      if (type === undefined) throw new Error("no type");
      const found = await probe(schema, type);
      expect(found.differences).toEqual([]);
      expect(found.taken).toBeGreaterThan(0);
      expect(found.asked).toBeGreaterThan(found.taken - 1);
    });
});

/** Each of these passes JSON Schema without a word, or with a wrong one. */
const LOST = {
  refine: [z.object({ a: z.string().refine((text) => text !== "x") }), "a: check-by-function"],
  "refine on an object": [
    z.object({ a: z.number() }).refine(({ a }) => a > 1),
    ": check-by-function",
  ],
  superRefine: [z.string().superRefine(() => undefined), ": check-by-function"],
  trim: [z.string().trim().min(1), ": value-changed"],
  "lower case": [z.string().toLowerCase(), ": value-changed"],
  coerce: [z.coerce.number(), ": coerce"],
  transform: [z.string().transform((text) => text.length), ": transform"],
  preprocess: [z.preprocess((value) => value, z.string()), ": changed-before"],
  "pipe to a second schema": [z.string().pipe(z.string().min(3)), ": second-schema"],
  codec: [z.codec(z.string(), z.number(), { decode: Number, encode: String }), ": transform"],
  catch: [z.string().catch("x"), ": catch"],
  date: [z.object({ at: z.date() }), "at: date"],
  "pattern with a flag": [z.string().regex(/^a+$/i), ": pattern-flags"],
  url: [z.url(), ": format-by-code"],
  custom: [z.custom<string>((value) => value === "x"), ": check-by-function"],
  "a default made anew": [
    z.object({ a: z.string().default(() => crypto.randomUUID()) }),
    "a: default-made-anew",
  ],
  "a form nobody listed": [z.map(z.string(), z.number()), ": unknown-form"],
  "an enum without values": [z.enum([]), ": unknown-form"],
  "an intersection with a check": [
    z.object({ a: z.string() }).and(z.record(z.string(), z.string())),
    ": an intersection",
  ],
  "behind a key that may be left out": [
    z.object({ a: z.array(z.string().trim()).optional() }),
    "a[]: value-changed",
  ],
  "of a schema that another was made from": [
    z
      .string()
      .refine((text) => text !== "x")
      .describe("no x")
      .max(3),
    ": check-by-function",
  ],
} satisfies Readonly<Record<string, readonly [schema: StandardSchema, loss: string]>>;

describe("what JSON Schema leaves out is an error with its place", () => {
  for (const [name, [schema, loss]] of Object.entries(LOST))
    test(name, () => {
      expect(read(schema).type).toBeUndefined();
      expect(reasonsOf(schema)).toContain(loss);
    });

  test("refused on their own words: strict objects and rules on keys", () => {
    expect(reasonsOf(z.strictObject({ a: z.string() }))).toEqual([": other keys are refused"]);

    expect(reasonsOf(z.record(z.enum(["a", "b"]), z.number()))).toEqual([
      ": a record with a rule on its keys",
    ]);
  });

  test("an output says what a transform gives as unknown", () => {
    expect(reasonsOf(z.string().transform(Number), "output")).toContain(": transform");
  });
});

const plain = (root: Schema.Json) =>
  new StandardReader(root, "input", new NameRegistry()).read("Sample");

describe("the reader by itself", () => {
  test("a word that it does not know is refused, wherever it stands", () => {
    expect(plain({ type: "string", contentEncoding: "base64" }).problems).toHaveLength(1);
    expect(plain({ type: "array", items: {}, uniqueItems: true }).problems).toHaveLength(1);
    expect(plain({ type: "object", patternProperties: {} }).problems).toHaveLength(1);
    expect(plain({ type: "string", format: "date-time" }).problems).toHaveLength(1);
    expect(plain({ minimum: 3 }).problems).toHaveLength(1);
  });

  test("an object that names no keys is refused: its keys would be gone without a word", () => {
    expect(plain({ type: "object", additionalProperties: true }).problems).toHaveLength(1);
    expect(plain({ type: "object", properties: {} }).type).toEqual({ kind: "empty" });
  });

  test("a reference is followed, and one to itself is refused", () => {
    const { type } = plain({
      $defs: { Name: { type: "string", maxLength: 3 } },
      type: "object",
      properties: { name: { $ref: "#/$defs/Name" } },
      required: ["name"],
    });

    expect(type === undefined ? "" : signatureOf(type)).toContain('"name":checked<text where');

    const loop = plain({
      $defs: { Loop: { type: "array", items: { $ref: "#/$defs/Loop" } } },
      $ref: "#/$defs/Loop",
    });

    expect(loop.problems.map(({ reason }) => reason)).toEqual(["a recursive type"]);
  });
});

test("a library without an adapter is refused", () => {
  const schema = z.string();
  const other = { "~standard": { ...schema["~standard"], vendor: "another" } };

  expect(reasonsOf(other)).toEqual([": a schema library without an adapter"]);
});

test("the comparison finds a loss that no adapter lists", async () => {
  const { type } = read(z.string());

  if (type === undefined) throw new Error("no type");

  const { differences } = await probe(z.string().trim(), type);

  const refused = await probe(
    z.string().refine((text) => text !== "ab"),
    type,
  );

  expect(differences.map(({ typescript }) => typescript)).toContain("reads another value");

  expect(refused.differences).toEqual([
    { at: "", value: "ab", typescript: "refuses" },
    ...refused.differences.slice(1),
  ]);
});

test("a loss is told as an error, with what the function does and where to write it", () => {
  const { problems } = read(z.object({ a: z.string().refine((text) => text !== "x") }));

  const { text, status } = answer({
    asked: [{ name: "sample.save", isDone: false, said: "its input" }],
    findings: findingsOf(problems, {
      about: "sample.save",
      file: "sample.ts",
      line: 3,
      column: 1,
      verify: "bun test",
    }),
    unchecked: [],
  });

  expect(status).toBe(1);
  expect(text).toContain("ERROR check-by-function (types)  sample.ts:3:1");
  expect(text).toContain('text !== "x"');
  expect(text).toContain("Blood would take what TypeScript refuses");
  expect(text).toContain("`a`");
});
