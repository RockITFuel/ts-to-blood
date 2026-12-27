import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { PgDatabase } from "drizzle-orm/pg-core";
import pg from "pg";
import { prepareValue } from "pg/lib/utils";
import { answer, STATUS } from "../../cli/check/format.ts";
import { wrapBuilders } from "../src/builders.ts";
import { wrapDriver } from "../src/driver.ts";
import { reportOf } from "../src/findings.ts";
import { placeAt, placesIn } from "../src/places.ts";
import { replay } from "../src/replay.ts";
import type { Line } from "../src/statement.ts";
import { clusterUrl } from "./cluster.ts";
import { jarsOn, rename, SEED } from "./shop.ts";

/** Each kind of mistake is planted in a statement of Blood, and has to be found by its code. */

const NAME = `capture_findings_${process.pid}`;

const address = clusterUrl().replace(/postgres$/u, NAME);

const admin = new pg.Client({ connectionString: clusterUrl() });

const lines: Line[] = [];

const undo: (() => void)[] = [];

beforeAll(async () => {
  await admin.connect();
  await admin.query(`create database ${NAME}`);
  const seeding = new pg.Client({ connectionString: address });
  await seeding.connect();
  await seeding.query(SEED);
  await seeding.end();
  await admin.query(`create database ${NAME}_copy template ${NAME}`);

  const root = import.meta.dir;
  const pool = new pg.Pool({ connectionString: address });
  undo.push(
    wrapDriver(pg, { root, write: (line) => lines.push(line), prepareValue }),
    wrapBuilders(PgDatabase, root),
  );

  const database = drizzle({ client: pool });
  await jarsOn(database, 1);
  await jarsOn(database, 2);
  await rename(database, 1, "upper", 2);
  await jarsOn(database, 2);

  for (const take of undo) take();
  await pool.end();
});

afterAll(async () => {
  await admin.query(`drop database ${NAME}_copy`);
  await admin.query(`drop database ${NAME}`);
  await admin.end();
});

const places = placesIn("shop.ts", readFileSync(join(import.meta.dir, "shop.ts"), "utf8"));

/** The report when Blood has this statement for one text, and the text of TypeScript for the others. */
interface Planted {
  readonly sql: string;
  /** For `$1`, `$2` ..: the place of its value in TypeScript. */
  readonly from: readonly number[];
}

async function reportWith(part: string, { sql, from }: Planted) {
  const client = new pg.Client({ connectionString: `${address}_copy` });
  await client.connect();

  const replayed = await replay(client, lines, {
    placeOf: ({ site }) => (site === null ? "" : (placeAt(places, site)?.place ?? "")),
    bloodFor: ({ text, parameters }) =>
      text.includes(part)
        ? { name: "Planted", sql, values: from.map((index) => parameters[index] ?? null) }
        : { name: "Same", sql: text, values: parameters },
  });

  await client.end();

  return reportOf({
    places,
    ...replayed,
    isOfSomebody: (_, column) => column === "shelf_id",
    verify: "bun test",
    expectedAt: () => ({ texts: [], isClosed: true, provenAs: "equal" }),
  });
}

const JARS = 'from "jar"';

const codesIn = async (part: string, sql: string, from: readonly number[]) => {
  const { findings } = await reportWith(part, { sql, from });

  return findings.flatMap(({ code }) => (code === "SQL_NOT_REACHED" ? [] : [code]));
};

test("the same rows in another way are no difference", async () => {
  const asDocument =
    "select jsonb_agg(jsonb_build_object('id', id)) as items from jar where shelf_id = $1";

  expect(await codesIn(JARS, asDocument, [0])).toEqual([]);
});

test("rows that TypeScript does not give", async () => {
  expect(await codesIn(JARS, "select id from jar where shelf_id >= $1", [0])).toEqual([
    "SQL_DIFFERS",
  ]);
});

test("a join that is never true", async () => {
  const joined =
    "select j.id from jar j join shelf s on s.id = j.shelf_id and s.name = j.label where j.shelf_id = $1";

  expect(await codesIn(JARS, joined, [0])).toEqual(["SQL_ALWAYS_EMPTY"]);
});

test("a write that touches another row, although it gives the same answer", async () => {
  const wide = "update shelf set name = $1 where id >= $2";
  expect(await codesIn('update "shelf"', wide, [0, 1])).toEqual(["SQL_DIFFERS"]);
});

test("a write that is not there at all shows in the rows after it", async () => {
  const lost = "insert into jar (id, shelf_id, label) select $1::int, $2::int, $3 where false";
  expect(await codesIn('insert into "jar"', lost, [0, 1, 2])).toEqual(["SQL_ALWAYS_EMPTY"]);
});

test("a place without a request is an error, and never clean", async () => {
  const report = await reportWith("nowhere", { sql: "", from: [] });

  const { findings, places: all } = report;

  expect(findings.map(({ code, about }) => [code, about])).toEqual([
    ["SQL_NOT_REACHED", "counted"],
    ["SQL_NOT_REACHED", "straight"],
    ["SQL_NOT_REACHED", "olderNames"],
  ]);

  expect(report.unchecked).toHaveLength(3);
  expect(answer(report).status).not.toBe(STATUS.clean);
  expect(all.filter(({ times }) => times > 0)).toHaveLength(4);
  expect(findings[0]).toMatchObject({ layer: "sql", file: "shop.ts", verify: "bun test" });
});
