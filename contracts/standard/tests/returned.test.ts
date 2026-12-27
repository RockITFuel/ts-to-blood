import { RPCJsonSerializer } from "@orpc/client";
import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { readJson } from "../../core/json-value.ts";
import { NameRegistry } from "../names.ts";
import { StandardReader } from "../reader.ts";
import { readAs } from "../takes.ts";
import { whole } from "./returned/handlers.ts";

/**
 * The type that the checker gives against what oRPC really sends for the same handler: its own
 * serializer turns the value into JSON, and the Blood type has to read exactly that.
 */

const Handlers = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      file: Schema.String,
      line: Schema.Int,
      name: Schema.String,
      schema: Schema.optionalKey(Schema.Json),
    }),
  ),
);

let found: (typeof Handlers)["Type"] = [];

beforeAll(() => {
  const folder = mkdtempSync(join(tmpdir(), "returned-"));

  try {
    const to = join(folder, "found.json");

    const run = Bun.spawnSync([
      "node",
      join(import.meta.dir, "../returned-types.ts"),
      "--source",
      join(import.meta.dir, "returned"),
      "--to",
      to,
    ]);

    if (run.success === false) throw new Error(run.stderr.toString());
    found = Schema.decodeUnknownSync(Handlers)(readFileSync(to, "utf8"));
  } finally {
    rmSync(folder, { recursive: true });
  }
}, 60_000);

function planOf(name: string) {
  const handler = found.find((one) => one.name === name);

  if (handler?.schema === undefined) throw new Error(`${name} was not found`);

  return new StandardReader(handler.schema, "output", new NameRegistry()).read("Out");
}

describe("what a handler returns is read as oRPC sends it", () => {
  for (const [name, handler] of Object.entries(whole))
    test(name, async () => {
      const { type, problems } = planOf(`whole.${name}`);
      expect(problems).toEqual([]);

      if (type === undefined) throw new Error("no type");
      const { json } = new RPCJsonSerializer().serializeJson(await handler());
      const sent = readJson(JSON.stringify(json));

      expect(readAs(type, sent)).toEqual({ value: sent });
    });
});

test("a handler that returns nothing has no schema, and is still listed with its place", () => {
  const silent = found.find(({ name }) => name === "nothing.silent");

  expect(silent?.schema).toBeUndefined();
  expect(silent?.file).toBe("handlers.ts");
  expect(silent?.line).toBeGreaterThan(1);
});

const LOST = {
  any: "a: any",
  unknown: "a: unknown",
  map: ": class",
  function: "a: function",
  class: "a: class",
  recursive: "children[]: recursive-type",
  maybe: ": undefined-value",
  moreKeys: ": other-keys-of-a-type",
};

describe("what the checker cannot tell, or JSON cannot hold, is an error with its place", () => {
  for (const [name, loss] of Object.entries(LOST))
    test(name, () => {
      const { type, problems } = planOf(`lost.${name}`);

      expect(type).toBeUndefined();
      expect(problems.map(({ field, reason }) => `${field}: ${reason}`)).toEqual([loss]);
    });
});
