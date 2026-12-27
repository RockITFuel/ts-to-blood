import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import pg from "pg";
import type { Statement } from "../src/statement.ts";
import { type Side, twoWriters } from "../src/two-writers.ts";

/** A made-up desk of tickets: the same work three times, once right, once without its row lock, once without its guard. */

const INITDB = [Bun.which("initdb"), "/usr/lib/postgresql/16/bin/initdb"].find(
  (path) => path !== null && existsSync(path),
);

/** A Postgres of its own, over a socket in its own folder only, so that it takes no port that another test has. */
const HOME = mkdtempSync(join(tmpdir(), "two-writers-"));

const url = `postgres://postgres@/postgres?host=${encodeURIComponent(HOME)}`;

const pool = new pg.Pool({ connectionString: url, max: 4 });

const postgres = (command: string, ...args: readonly string[]) => {
  const done = Bun.spawnSync([join(dirname(INITDB ?? ""), command), ...args], { stderr: "pipe" });

  if (done.success === false) throw new Error(`${command}: ${done.stderr.toString()}`);
};

const SCHEMA = `create table ticket (id int primary key, status text not null, owner text);
  create table note (id int primary key, body text, removed boolean not null default false)`;

const WORLD = `truncate ticket, note; insert into ticket values (1, 'open', null); insert into note values (1, 'hello', false)`;

const STATEMENTS = {
  read: "select status from ticket where id = $1 for update",
  claim: "update ticket set owner = $2, status = 'taken' where id = $1",
  remove:
    "update note set body = null, removed = true where id = $1 and body is not null returning id",
};

interface Faults {
  readonly isWithoutLock?: boolean;
  readonly isWithoutGuard?: boolean;
}

/** `claim` looks before it writes; `remove` lets the WHERE of the write decide. */
async function answer(request: string, { isWithoutLock, isWithoutGuard }: Faults): Promise<string> {
  if (request === "remove") {
    const text = isWithoutGuard
      ? STATEMENTS.remove.replace(" and body is not null", "")
      : STATEMENTS.remove;

    const done = await pool.query(text, ["1"]);

    return done.rowCount === 0 ? "not found" : "removed";
  }

  const client = await pool.connect();

  try {
    await client.query("begin");

    const { rows } = await client.query<{ status: string }>(
      isWithoutLock ? STATEMENTS.read.replace(" for update", "") : STATEMENTS.read,
      ["1"],
    );

    if (rows[0]?.status !== "open") return "taken already";
    await client.query(STATEMENTS.claim, ["1", "ada"]);
    await client.query("commit");

    return "yours";
  } finally {
    await client.query("rollback");
    client.release();
  }
}

const side = (name: string, faults: Faults): Side => ({
  name,
  ask: (request) => answer(request, faults),
});

const sent = (request: string, text: string, parameters: string[]): Statement => ({
  order: 0,
  connection: 0,
  transaction: null,
  site: `desk.ts:${text.slice(0, 12)}`,
  request,
  rows: 1,
  error: null,
  text,
  parameters,
});

const raced = (faults: Faults) =>
  twoWriters({
    url,
    statements: [
      sent("claim", STATEMENTS.read, ["1"]),
      sent("claim", STATEMENTS.claim, ["1", "ada"]),
      sent("remove", STATEMENTS.remove, ["1"]),
    ],
    reset: async () => {
      await pool.query(WORLD);
    },
    rows: async () => {
      const tickets = await pool.query("select * from ticket order by id");
      const notes = await pool.query("select * from note order by id");

      return JSON.stringify([tickets.rows, notes.rows]);
    },
    sides: [side("right", {}), side("other", faults)],
    patienceMs: 1500,
  });

const differencesAt = async (faults: Faults) => {
  const { races, unmet } = await raced(faults);
  expect(unmet).toEqual([]);

  return [
    ...new Set(
      races.flatMap(({ request, difference }) => (difference === undefined ? [] : [request])),
    ),
  ];
};

beforeAll(async () => {
  if (INITDB === undefined) return;
  const data = join(HOME, "data");
  postgres("initdb", "-D", data, "-U", "postgres", "-A", "trust", "--no-sync");
  const options = `-k ${HOME} -c listen_addresses=''`;
  postgres("pg_ctl", "-D", data, "-w", "-l", join(HOME, "server.log"), "-o", options, "start");
  await pool.query(SCHEMA);
});

afterAll(async () => {
  await pool.end();

  if (INITDB !== undefined) postgres("pg_ctl", "-D", join(HOME, "data"), "-m", "immediate", "stop");
  rmSync(HOME, { recursive: true, force: true });
});

test.skipIf(INITDB === undefined)(
  "the same work on both sides differs in nothing, and every place was met",
  async () => {
    expect(await differencesAt({})).toEqual([]);
  },
  60_000,
);

test.skipIf(INITDB === undefined)(
  "a lost row lock is found",
  async () => {
    expect(await differencesAt({ isWithoutLock: true })).toEqual(["claim"]);
  },
  60_000,
);

test.skipIf(INITDB === undefined)(
  "a lost guard in the WHERE of a write is found",
  async () => {
    expect(await differencesAt({ isWithoutGuard: true })).toEqual(["remove"]);
  },
  60_000,
);
