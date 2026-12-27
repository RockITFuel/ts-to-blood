import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PgDatabase } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/node-postgres";
import { PgDatabase as OlderPgDatabase } from "drizzle-orm-0-45/pg-core";
import { drizzle as olderDrizzle } from "drizzle-orm-0-45/node-postgres";
import pg from "pg";
import { prepareValue } from "pg/lib/utils";
import { wrapBuilders } from "../src/builders.ts";
import { wrapDriver } from "../src/driver.ts";
import { type Line, statementsIn } from "../src/statement.ts";
import { clusterUrl } from "./cluster.ts";
import { counted, jarsOn, olderNames, rename, SEED, straight } from "./shop.ts";

/** What is written down is what Postgres gets, and where it comes from. */

const NAME = `capture_test_${process.pid}`;

const lines: Line[] = [];

const undo: (() => void)[] = [];

const admin = new pg.Pool({ connectionString: clusterUrl(), max: 1 });

const pool = new pg.Pool({ connectionString: clusterUrl().replace(/postgres$/u, NAME), max: 3 });

const database = drizzle({ client: pool });

const older = olderDrizzle(pool);

beforeAll(async () => {
  await admin.query(`create database ${NAME}`);
  await pool.query(SEED);
  const root = import.meta.dir;
  undo.push(
    wrapDriver(pg, { root, write: (line) => lines.push(line), prepareValue }),
    wrapBuilders(PgDatabase, root),
    wrapBuilders(OlderPgDatabase, root),
  );
});

beforeEach(() => {
  lines.length = 0;
});

afterAll(async () => {
  for (const take of undo) take();
  await pool.end();
  await admin.query(`drop database ${NAME}`);
  await admin.end();
});

const SHOP = readFileSync(join(import.meta.dir, "shop.ts"), "utf8").split("\n");

/** The text of the source at the place that was written down. */
const sourceAt = (site: string | null) => {
  const [, line = "0"] = /^shop\.ts:(\d+):/u.exec(site ?? "") ?? [];

  return SHOP[Number(line) - 1]?.trim();
};

test("a query has its text, its parameters, its rows and the line that starts it", async () => {
  expect(await jarsOn(database, 1)).toHaveLength(2);
  const [one] = statementsIn(lines);

  expect(one).toMatchObject({
    text: 'select "id" from "jar" where "jar"."shelf_id" = $1',
    parameters: ["1"],
    rows: 2,
    transaction: null,
  });

  expect(sourceAt(one?.site ?? null)).toBe(".select({ id: jar.id })");
});

test("a condition that depends on the input gives a second text at the same place", async () => {
  await jarsOn(database, 1);
  await jarsOn(database, 1, "plum");
  const [one, other] = statementsIn(lines);
  expect(one?.site).toBe(other?.site ?? "");
  expect(one?.text).not.toBe(other?.text ?? "");
});

test("a transaction keeps its order, its lock and its rollback", async () => {
  await rename(database, 1, "upper", 2);
  await expect(rename(database, 1, "lost", 7)).rejects.toThrow("no such shelf");
  const all = statementsIn(lines);

  expect(all.map(({ text }) => text.split(" ")[0])).toEqual([
    "begin",
    "update",
    "select",
    "insert",
    "commit",
    "begin",
    "update",
    "select",
    "rollback",
  ]);

  expect(new Set(all.slice(0, 5).map(({ transaction }) => transaction)).size).toBe(1);
  expect(all[5]?.transaction).not.toBe(all[4]?.transaction ?? null);
  expect(all[2]?.text).toEndWith("for update");
  expect(sourceAt(all[3]?.site ?? null)).toStartWith("await tx.insert(jar)");
});

test("raw SQL has its place too, through Drizzle and straight to the driver", async () => {
  await counted(database);
  await straight(pool, "fig");
  const [through, past] = statementsIn(lines);
  expect(sourceAt(through?.site ?? null)).toStartWith("database.execute(");
  expect(sourceAt(past?.site ?? null)).toStartWith("pool.query(");
  expect(past).toMatchObject({ parameters: ["fig"], rows: 1 });
});

test("Postgres gets the text without the place", async () => {
  await jarsOn(database, 1);

  const { rows } = await admin.query(
    'select query from pg_stat_activity where datname = $1 and query like \'select "id" from "jar"%\'',
    [NAME],
  );

  expect(rows.length).toBeGreaterThan(0);
  expect(rows.every(({ query }) => query.includes("site:") === false)).toBe(true);
});

test("an older Drizzle is written down in the same way", async () => {
  expect(await olderNames(older, 2)).toEqual([{ name: "low" }]);
  const [one] = statementsIn(lines);
  expect(one).toMatchObject({ parameters: ["2"], rows: 1 });
  expect(sourceAt(one?.site ?? null)).toStartWith("database.select(");
});

test("a refusal of Postgres is written down, and a callback is still called", async () => {
  await expect(pool.query("select nothing from jar")).rejects.toThrow();

  const answer = await new Promise((resolve, reject) => {
    pool.query("select 1 as one", (error, result) =>
      error ? reject(error) : resolve(result.rows),
    );
  });

  expect(answer).toEqual([{ one: 1 }]);
  const [refused, called] = statementsIn(lines);
  expect(refused?.error).toBe("42703");
  expect(called?.rows).toBe(1);
});
