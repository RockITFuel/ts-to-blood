import { expect, test } from "bun:test";
import { join } from "node:path";
import { checkedConfig, readConfig, WrongConfig, type ToolConfig } from "../../config.ts";
import { outsideCallsIn, reachedFrom } from "../calls.ts";
import { isTenantBound, proceduresOf, rightsOf } from "../procedures.ts";
import { openApp } from "../program.ts";

/** A minimal shop app to verify the generic toolkit against its config. */

const SHOP = join(import.meta.dir, "../../examples/shop");

const config = await readConfig(join(SHOP, "ts-to-blood.config.ts"));

const app = openApp(config, join(SHOP, "source.json"));

const procedures = proceduresOf(app);

test("procedures are found by the shape of the config, with the rights of their guards", () => {
  expect(procedures.map((one) => [one.name, rightsOf(one).map(({ action }) => action)])).toEqual([
    ["ordersRouter.ship", ["role:clerk"]],
    ["ordersRouter.find", ["role:clerk"]],
  ]);
  expect(procedures.some((one) => isTenantBound(one, config.permits.tenantKeys))).toBe(false);
});

test("every call outside is named, also behind a function, and a query is none", () => {
  const [ship, find] = procedures.map((one) =>
    outsideCallsIn(
      app,
      reachedFrom(app, one.call.arguments).flatMap((found) => found.body ?? []),
    ),
  );

  expect(ship?.map(({ call, category, line }) => [call, category, line])).toEqual([
    ["MailClient.send", "MAIL", 15],
    ["fetch", "HTTP", 22],
    ["Audit.note", "SDK", 23],
  ]);
  expect(find).toEqual([]);
});

/** As a file can have it, also with what no type allows. */
const saidOf = (loaded: ToolConfig): string => {
  try {
    checkedConfig(loaded, "x.config.ts");
  } catch (error) {
    if (error instanceof WrongConfig) return error.message;
    throw error;
  }

  return "nothing";
};

test("a config says every problem, one line each", () => {
  const broken: ToolConfig = Object.assign(
    { ...config },
    {
      procedures: { middleware: [], handler: [], roots: ["procedure"] },
      libraries: undefined,
      jobs: { starts: [], classes: { nightly: { mode: "durable", idempotencyKey: "day" } } },
    },
  );

  const lines = saidOf(broken).split("\n");

  expect(lines).toHaveLength(3);
  expect(lines.join("\n")).toContain("`libraries` is not there");
  expect(lines.join("\n")).toContain("no procedure would be found");
  expect(lines.join("\n")).toContain('jobs.classes["nightly"]');
});

const CLI = join(import.meta.dir, "../../cli.ts");

test("a repository without a config ends with 3 and reports the missing config", () => {
  const { exitCode, stderr } = Bun.spawnSync([
    "bun",
    CLI,
    "check",
    "src",
    "--source-file",
    join(SHOP, "nowhere/source.json"),
  ]);

  expect(exitCode).toBe(3);
  expect(stderr.toString()).toContain("nowhere/ts-to-blood.config.ts is not there");
});
