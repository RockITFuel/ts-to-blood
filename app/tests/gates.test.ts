import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { readConfig, type ToolConfig } from "../../config.ts";
import { gatesOf } from "../gates.ts";
import { openApp } from "../program.ts";

/** What stands in the way of a port of the made-up shop beside the forms of the translator. */

const SHOP = join(import.meta.dir, "../../examples/shop");

const config = await readConfig(join(SHOP, "ts-to-blood.config.ts"));

const ASKED = ["src/orders.ts", "src/jobs.ts"];

const run = (with_: Partial<ToolConfig> = {}, capture?: string, translated = new Set<string>()) =>
  gatesOf(openApp({ ...config, ...with_ }, join(SHOP, "source.json")), {
    asked: ASKED,
    translated,
    capture,
    verify: "cli.ts check src",
  });

const said = (gates: ReturnType<typeof run>) =>
  gates.findings.map(({ code, file, line, about }) => `${code} ${file}:${line} ${about}`);

test("a job without a class, a raw clock and a query that nothing saw are errors", () => {
  expect(said(run())).toEqual([
    "ACCESS_UNREAD src/orders.ts:19 ordersRouter.ship",
    "CLOCK_RAW src/jobs.ts:9 startReminders",
    "JOB_UNCLASSIFIED src/jobs.ts:8 src/jobs.ts#startReminders",
    "JOB_UNCLASSIFIED src/jobs.ts:10 reminder",
    "SQL_NOT_REACHED src/orders.ts:20 ordersRouter",
    "SQL_NOT_REACHED src/orders.ts:29 ordersRouter",
  ]);
});

test("a parameter default and what translates with a clock are listed, and no error", () => {
  const gates = run({}, undefined, new Set(["src/jobs.ts#startReminders"]));

  expect(said(gates).filter((one) => one.startsWith("CLOCK"))).toEqual([]);
  expect(gates.notes.join("\n")).toContain("src/jobs.ts:5 new Date(): a parameter default");
  expect(gates.notes.join("\n")).toContain("src/jobs.ts:9 Date.now(): needs { Clock }");
});

test("a class of the config takes a job away", () => {
  const gates = run({
    jobs: {
      starts: [],
      classes: {
        reminder: { mode: "durable", idempotencyKey: "order and day", lease: "1 minute" },
        "src/jobs.ts#startReminders": { mode: "side-by-side" },
      },
    },
  });

  expect(said(gates).filter((one) => one.startsWith("JOB"))).toEqual([]);
});

const sent = (order: number, line: number, column: number, text: string) =>
  JSON.stringify({
    kind: "sent",
    order,
    connection: 1,
    transaction: null,
    text,
    parameters: ["1"],
    site: `src/orders.ts:${line}:${column}`,
  });

test("a captured text takes its place away", () => {
  const folder = mkdtempSync(join(tmpdir(), "shop-capture-"));

  try {
    writeFileSync(
      join(folder, "shop.jsonl"),
      `${sent(1, 20, 16, "update orders set shipped = true where id = $1")}\n`,
    );

    expect(said(run({}, folder)).filter((one) => one.startsWith("SQL"))).toEqual([
      "SQL_NOT_REACHED src/orders.ts:29 ordersRouter",
    ]);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("no procedure at all is an error", () => {
  const gates = run({
    procedures: { middleware: ["use"], handler: ["resolve"], roots: ["procedure"] },
  });

  expect(said(gates).some((one) => one.startsWith("NO_PROCEDURES"))).toBe(true);
});

test("an import that leads nowhere is an error, for its types are any", () => {
  const folder = mkdtempSync(join(tmpdir(), "shop-broken-"));

  try {
    writeFileSync(
      join(folder, "source.json"),
      JSON.stringify({ commit: "HEAD", repository: ".", folders: ["."], files: [] }),
    );
    writeFileSync(
      join(folder, "a.ts"),
      'import { gone } from "not-installed";\nexport const x = gone;\n',
    );

    const gates = gatesOf(openApp(config, join(folder, "source.json")), {
      asked: ["a.ts"],
      translated: new Set(),
      capture: undefined,
      verify: "cli.ts check a.ts",
    });

    expect(said(gates)).toEqual([
      "TYPE_ANY a.ts:1 not-installed",
      "NO_PROCEDURES a.ts:1 the source",
    ]);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

const CLI = join(import.meta.dir, "../../cli.ts");

test("cli.ts check gives the findings as JSON and ends with 1", () => {
  const { exitCode, stdout } = Bun.spawnSync(
    ["bun", CLI, "check", "src", "--json", "--source-file", join(SHOP, "source.json")],
    { cwd: SHOP },
  );

  const report: { readonly findings: readonly { readonly code: string }[] } = JSON.parse(
    stdout.toString(),
  );

  expect(exitCode).toBe(1);
  expect(new Set(report.findings.map(({ code }) => code))).toContain("JOB_UNCLASSIFIED");
}, 60_000);

const access = (gates: ReturnType<typeof run>) =>
  gates.findings.flatMap(({ code, kind, about, layer }) =>
    layer === "access" ? [`${kind} ${code} ${about}`] : [],
  );

test("access is judged by the guards and the tenant keys of the config", () => {
  const [guard] = config.permits.guards;

  if (guard === undefined) throw new Error("The shop has a guard");
  // A call that nobody has the code of can be a guard, until the config gives it a port.
  expect(access(run())).toEqual(["ask ACCESS_UNREAD ordersRouter.ship"]);

  const outside = [...config.outside, { matches: /^Audit\.note$/, port: "shop.Audit" }];

  expect(access(run({ outside }))).toEqual([]);
  const notGuards = [/^Audit\.note$/];

  expect(access(run({ permits: { guards: [guard], tenantKeys: [], notGuards } }))).toEqual([]);

  expect(access(run({ outside, permits: { guards: [], tenantKeys: [] } }))).toEqual([
    "ask ACCESS_NO_RIGHT ordersRouter.ship",
    "ask ACCESS_NO_RIGHT ordersRouter.find",
  ]);

  expect(access(run({ outside, permits: { guards: [guard], tenantKeys: ["shopId"] } }))).toEqual([
    "ask ACCESS_NO_TENANT ordersRouter.ship",
    "ask ACCESS_NO_TENANT ordersRouter.find",
  ]);

  const unread = { ...guard, gives: () => undefined };

  expect(access(run({ outside, permits: { guards: [unread], tenantKeys: [] } }))).toEqual([
    "ask ACCESS_UNREAD ordersRouter.ship",
    "ask ACCESS_UNREAD ordersRouter.find",
  ]);
}, 60_000);

test("a handler method that no procedure starts is no procedure", () => {
  const folder = mkdtempSync(join(tmpdir(), "shop-effect-"));

  try {
    writeFileSync(
      join(folder, "source.json"),
      JSON.stringify({ commit: "HEAD", repository: ".", folders: ["."], files: [] }),
    );
    writeFileSync(
      join(folder, "a.ts"),
      "declare const Layer: { handler(a: () => void): void };\nexport const x = Layer.handler(() => {});\n",
    );

    const gates = gatesOf(openApp(config, join(folder, "source.json")), {
      asked: ["a.ts"],
      translated: new Set(),
      capture: undefined,
      verify: "cli.ts check a.ts",
    });

    expect(said(gates)).toEqual(["NO_PROCEDURES a.ts:1 the source"]);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("a constant that starts with a root starts procedures too", () => {
  const source = ts.createSourceFile(
    "a.ts",
    "const authed = procedure.use(x); export const a = authed.handler(() => 1); work.handler(() => 2);",
    ts.ScriptTarget.Latest,
    true,
  );

  const app = openApp(config, join(SHOP, "source.json"), []);

  expect(app.source.entriesIn(source)).toHaveLength(1);
});

test("cli.ts proc gives the checklist of a procedure of another repository", () => {
  const { exitCode, stdout } = Bun.spawnSync(
    ["bun", CLI, "proc", "ordersRouter.ship", "--source-file", join(SHOP, "source.json")],
    { cwd: SHOP },
  );

  const text = stdout.toString();

  expect(exitCode).toBe(0);
  expect(text).toContain("role:clerk (src/orders.ts:19)");
  expect(text).toContain("MAIL MailClient.send (src/orders.ts:15)");
  expect(text).toContain("WRITES orders (src/orders.ts:20)");
  expect(text).toContain('"FORBIDDEN" (src/guards.ts:7)');
  expect(text).toContain("repeats");
}, 60_000);
