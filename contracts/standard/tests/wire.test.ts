import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";

/** `WIRE.md` says nothing that was not recorded: each line of an example is in the bytes of its wire. */

const FILES = { "1.17.3": "orpc-1.17.3", "2": "orpc-2.0.0-beta.48" } as const;

const Cases = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      name: Schema.String,
      body: Schema.optionalKey(Schema.String),
      answer: Schema.String,
      answerBase64: Schema.optionalKey(Schema.String),
    }),
  ),
);

const casesOf = (wire: keyof typeof FILES) =>
  Schema.decodeUnknownSync(Cases)(
    readFileSync(join(import.meta.dir, `../wire-fixtures/${FILES[wire]}.gen.json`), "utf8"),
  );

const text = readFileSync(join(import.meta.dir, "../WIRE.md"), "utf8");

const examples = (wire: keyof typeof FILES) =>
  [...text.matchAll(/^```(\S+)\n(.*?)\n```$/gmsu)].flatMap(([, own, lines = ""]) =>
    own === wire ? lines.split("\n") : [],
  );

describe("the examples of WIRE.md are recorded bytes", () => {
  for (const wire of ["1.17.3", "2"] as const)
    test(wire, () => {
      const recorded = casesOf(wire).map(({ body = "", answer }) => `${body}\n${answer}`);
      const lines = examples(wire);

      expect(lines.length).toBeGreaterThan(1);

      expect(lines.filter((line) => recorded.every((one) => one.includes(line) === false))).toEqual(
        [],
      );
    });
});

test("both oRPC wire versions cover the same cases, and a streamed batch of oRPC 2 has length prefixes", () => {
  const [one, two] = [casesOf("1.17.3"), casesOf("2")];
  const names = new Set(two.map(({ name }) => name));

  expect(one.every(({ name }) => names.has(name))).toBe(true);

  const streamed = two.find(({ name }) => name === "batch: streaming")?.answerBase64 ?? "";
  const bytes = Buffer.from(streamed, "base64");
  const found: string[] = [];

  for (let at = 0; at < bytes.length; at += 4 + bytes.readUInt32BE(at))
    found.push(bytes.toString("utf8", at + 4, at + 4 + bytes.readUInt32BE(at)));

  expect(found).toHaveLength(3);

  const buffered = two.find(({ name }) => name === "batch: buffered")?.answer;
  expect(`[${found.join(",")}]`).toBe(buffered ?? "");
});
