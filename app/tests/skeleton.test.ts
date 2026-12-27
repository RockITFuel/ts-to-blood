import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { missingStops, stopsIn } from "../../cli/scaffold/outside-calls.ts";
import { readConfig } from "../../config.ts";
import { openApp } from "../program.ts";
import { skeletonOf } from "../skeleton.ts";

/** The skeleton of the made-up shop: every call that leaves it stops `blood check`, and none is a comment alone. */

const SHOP = join(import.meta.dir, "../../examples/shop");

const config = await readConfig(join(SHOP, "ts-to-blood.config.ts"));

const app = openApp(config, join(SHOP, "source.json"));

const skeleton = skeletonOf(app, new Set(["src/orders.ts", "src/jobs.ts"]));

const count = (files: typeof skeleton.files) =>
  [...stopsIn(files).values()].reduce((sum, one) => sum + one, 0);

test("there are as many stops as calls, also for what no operation reaches", () => {
  expect(skeleton.calls.map(({ call, file }) => `${file} ${call}`)).toEqual([
    "src/orders.ts MailClient.send",
    "src/orders.ts fetch",
    "src/orders.ts Audit.note",
    "src/jobs.ts setInterval",
    "src/jobs.ts Queue.add",
  ]);
  expect(count(skeleton.files)).toBe(skeleton.calls.length);
  expect(missingStops(skeleton.calls, skeleton.files)).toEqual([]);
});

test("a stop says category, call, place and port, and every operation stops at its own parts", () => {
  const text = skeleton.files.map((file) => file.text).join("\n");

  expect(text).toContain("MAIL: MailClient.send at src/orders.ts:15 — port shop.Mailer");
  expect(text).toContain("HTTP: fetch at src/orders.ts:22 — no port yet: write one in Blood");
  expect(text).toContain("ACCESS: role:clerk — write the permit");
  expect(text).toContain("LOGIC: what ordersRouter.find does — write it");
  expect(text).toContain("fn orders_router_ship(order_id: shop.OrderId, to: str)");
});

test("an input that may be left out and a list of records have their types", () => {
  const folder = mkdtempSync(join(tmpdir(), "shop-types-"));

  try {
    writeFileSync(
      join(folder, "source.json"),
      JSON.stringify({ commit: "HEAD", repository: ".", folders: ["."], files: [] }),
    );
    writeFileSync(
      join(folder, "a.ts"),
      `declare const procedure: { handler(run: (request: { input: Input }) => unknown): unknown };
type Line = { partId: string; count: number };
type Input = { limit?: number; lines: Line[]; kind: "in" | "out" };
export const add = procedure.handler(({ input }) => input);
`,
    );

    const { files } = skeletonOf(openApp(config, join(folder, "source.json")), new Set(["a.ts"]));
    const [operations] = files;

    expect(operations?.text).toContain("fn add(limit: Option<f64>, lines: Vec<Line>, kind: str)");
    expect(operations?.text).toContain(
      "pub struct Line {\n    pub part_id: str,\n    pub count: f64,\n}",
    );
  } finally {
    rmSync(folder, { recursive: true });
  }
}, 30_000);
