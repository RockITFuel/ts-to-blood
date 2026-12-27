import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** `cli.ts race` for one procedure of the made-up shop, with two sides over a Postgres of its own. */

const INITDB = [Bun.which("initdb"), "/usr/lib/postgresql/16/bin/initdb"].find(
  (path) => path !== null && existsSync(path),
);

const PG = join(import.meta.dir, "../../node_modules/pg");

const SHOP = join(import.meta.dir, "../../examples/shop");

const CLI = join(import.meta.dir, "../../cli.ts");

const HOME = mkdtempSync(join(tmpdir(), "shop-race-"));

const isSkipped = INITDB === undefined || existsSync(PG) === false;

const postgres = (command: string, ...args: readonly string[]) => {
  const done = Bun.spawnSync([join(dirname(INITDB ?? ""), command), ...args], { stderr: "pipe" });

  if (done.success === false) throw new Error(`${command}: ${done.stderr.toString()}`);
};

/** The update of `ship`, and on the other side the same one, or one that only writes an open order. */
const harness = (other: string) => `
import pg from ${JSON.stringify(join(PG, "lib/index.js"))};

const url = ${JSON.stringify(`postgres://postgres@/postgres?host=${encodeURIComponent(HOME)}`)};
const pool = new pg.Pool({ connectionString: url, max: 3 });
const side = (name, text) => ({
  name,
  ask: async () => String((await pool.query(text, ["o1"])).rowCount),
});

export default {
  url,
  patienceMs: 1500,
  reset: async () => {
    await pool.query("truncate orders");
    await pool.query("insert into orders values ('o1', false)");
  },
  rows: async () => JSON.stringify((await pool.query("select * from orders")).rows),
  sides: [
    side("typescript", "update orders set shipped = true where id = $1"),
    side("blood", ${JSON.stringify(other)}),
  ],
};
`;

const sent = (order: number, text: string) =>
  [
    JSON.stringify({ kind: "mark", name: "ship", isRestored: true }),
    JSON.stringify({
      kind: "sent",
      order,
      connection: 1,
      transaction: null,
      text,
      parameters: ["o1"],
      site: "src/orders.ts:20:16",
    }),
    JSON.stringify({ kind: "answered", order, rows: 1, error: null }),
  ].join("\n");

const UPDATE = "update orders set shipped = true where id = $1";

const UPSERT = "insert into orders values ($1, true) on conflict (id) do update set shipped = true";

async function raced(statement: string, other: string) {
  const capture = join(HOME, "capture.jsonl");
  const file = join(HOME, `harness-${Bun.hash(other)}.mjs`);
  writeFileSync(capture, `${sent(1, statement)}\n`);
  writeFileSync(file, harness(other));

  const started = Bun.spawn(
    [
      process.execPath,
      CLI,
      "race",
      "ordersRouter.ship",
      "--capture",
      capture,
      "--harness",
      file,
      "--source-file",
      join(SHOP, "source.json"),
    ],
    { cwd: SHOP, stdout: "pipe", stderr: "pipe" },
  );

  const [code, said] = await Promise.all([started.exited, new Response(started.stdout).text()]);

  return { code, said };
}

beforeAll(() => {
  if (isSkipped) return;
  const data = join(HOME, "data");
  postgres("initdb", "-D", data, "-U", "postgres", "-A", "trust", "--no-sync");
  const options = `-k ${HOME} -c listen_addresses=''`;
  postgres("pg_ctl", "-D", data, "-w", "-l", join(HOME, "server.log"), "-o", options, "start");
  postgres(
    "psql",
    "-h",
    HOME,
    "-U",
    "postgres",
    "-c",
    "create table orders (id text primary key, shipped boolean not null)",
  );
}, 60_000);

afterAll(() => {
  if (isSkipped === false) postgres("pg_ctl", "-D", join(HOME, "data"), "-m", "immediate", "stop");
  rmSync(HOME, { recursive: true, force: true });
});

test.skipIf(isSkipped)(
  "the same write on both sides passes, a lost or added guard differs",
  async () => {
    expect(await raced(UPDATE, UPDATE)).toMatchObject({ code: 0 });

    const guarded = await raced(UPDATE, `${UPDATE} and shipped = false`);

    expect(guarded.code).toBe(1);
    expect(guarded.said).toContain("DIFFERS  src/orders.ts:20");
  },
  180_000,
);

test.skipIf(isSkipped)(
  "an upsert is named as not raced, and is no pass",
  async () => {
    const { code, said } = await raced(UPSERT, UPDATE);

    expect(code).toBe(2);
    expect(said).toContain("NOT RACED  src/orders.ts:20  `on conflict do update` is not raced");
  },
  180_000,
);
