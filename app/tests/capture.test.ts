import { expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { preloadText } from "../../capture/src/install.ts";
import { linesOf } from "../../capture/src/statement.ts";
import { readConfig } from "../../config.ts";
import { BLOOD } from "../../toolchain.ts";
import { gatesOf } from "../gates.ts";
import { proceduresOf } from "../procedures.ts";
import { openApp } from "../program.ts";
import { capturedFrom, overviewOf } from "../statements.ts";

/**
 * The made-up shop runs against a Postgres of its own with the driver wrapped by `capture/`, and `check` holds its places
 * against what was recorded. It needs Postgres and `bun install` in `capture/`; without those it is skipped.
 */

const SHOP = join(import.meta.dir, "../../examples/shop");

const PACKAGES = join(import.meta.dir, "../../node_modules");

const PG = join(PACKAGES, "pg");

const INITDB = [Bun.which("initdb"), "/usr/lib/postgresql/16/bin/initdb"].find(
  (path) => path !== null && existsSync(path),
);

/** Stands for the SDK that a test must not reach. */
const STUBS = { postmark: "export class MailClient { async send() {} }" };

const DRIVER = `
import { Pool } from "pg";
import { ordersRouter } from "./src/orders.ts";

const pool = new Pool();
await pool.query("create table orders (id text primary key, shipped boolean not null)");
await pool.query("insert into orders values ('o1', false)");
await pool.end();
globalThis.fetch = async () => new Response();
const router = ordersRouter({ note: () => {} });
const request = { input: { orderId: "o1", to: "a@example.test" }, context: { caller: { id: "u1", role: "clerk" } } };
for (const name of process.argv.slice(2)) await router[name](request);
process.exit(0);
`;

const run = (command: readonly string[], options: Parameters<typeof Bun.spawnSync>[1] = {}) => {
  const done = Bun.spawnSync([...command], { ...options, stdout: "pipe", stderr: "pipe" });

  if (done.success === false)
    throw new Error(`${command.join(" ")}: ${done.stderr?.toString() ?? ""}`);
};

/** A copy of the shop with the real `pg`, and its procedures called; gives the file of the capture. */
function captured(
  home: string,
  names: readonly string[],
  driver = DRIVER,
  databases: readonly (readonly [string, string])[] = [],
): string {
  const root = join(home, `r${Bun.hash(names.join("-")).toString(36)}`);
  const file = join(root, "capture.jsonl");
  const data = join(root, "data");
  const bin = dirname(INITDB ?? "");

  cpSync(SHOP, root, { recursive: true });
  mkdirSync(join(root, "node_modules"), { recursive: true });

  for (const name of ["pg", "drizzle-orm"])
    symlinkSync(join(PACKAGES, name), join(root, "node_modules", name));

  for (const [name, code] of Object.entries(STUBS)) {
    mkdirSync(join(root, "node_modules", name));
    writeFileSync(join(root, "node_modules", name, "index.js"), code);
  }

  writeFileSync(join(root, "package.json"), '{ "type": "module" }');
  writeFileSync(join(root, "driver.ts"), driver);
  writeFileSync(join(root, "preload.ts"), preloadText({ root, packagesOf: ".", databases, file }));

  run([join(bin, "initdb"), "-D", data, "-U", "postgres", "-A", "trust", "--no-sync"]);
  // Over a socket in its own folder only, so that no port is taken.
  run([
    join(bin, "pg_ctl"),
    "-D",
    data,
    "-w",
    "-l",
    join(root, "server.log"),
    "-o",
    `-k ${root} -c listen_addresses=''`,
    "start",
  ]);

  try {
    run([process.execPath, "--preload", "./preload.ts", "driver.ts", ...names], {
      cwd: root,
      env: {
        PATH: process.env["PATH"] ?? "",
        BUN_JSC_useTailCalls: "0",
        PGHOST: root,
        PGUSER: "postgres",
        PGDATABASE: "postgres",
      },
    });
  } finally {
    run([join(bin, "pg_ctl"), "-D", data, "-m", "immediate", "stop"]);
  }

  return file;
}

test.skipIf(INITDB === undefined || existsSync(PG) === false)(
  "what the pg driver recorded takes the places of the shop away, and no others",
  async () => {
    const config = await readConfig(join(SHOP, "ts-to-blood.config.ts"));
    const app = openApp(config, join(SHOP, "source.json"), ["src/orders.ts"]);
    const home = mkdtempSync(join(tmpdir(), "shop-pg-"));

    const sql = (capture: string) =>
      gatesOf(app, {
        asked: ["src/orders.ts"],
        translated: new Set(),
        capture,
        verify: "cli.ts check src",
      }).findings.flatMap(({ layer, code, line }) => (layer === "sql" ? [`${code} ${line}`] : []));

    try {
      expect(sql(captured(home, ["ship"]))).toEqual(["SQL_NOT_REACHED 29"]);
      expect(sql(captured(home, ["ship", "find"]))).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
  180_000,
);

const DATABASES = [["drizzle-orm/pg-core", "PgDatabase"]] as const;

const DRIZZLE_DRIVER = `
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { listed, openOnly, shippedOf, unship } from "./src/stock.ts";

const pool = new Pool();
await pool.query("create table orders (id text primary key, shipped boolean not null)");
const database = drizzle({ client: pool });
for (const name of process.argv.slice(2)) {
  if (name === "shippedOf") await shippedOf(database, "o1");
  if (name === "unship") await unship(database, "o1");
  if (name === "listed") await listed(database, "o1");
  if (name === "listedBy") await listed(database, "o1", true);
  if (name === "openOnly") await openOnly(database, "o1");
  if (name === "openOnlyBy") await openOnly(database, "o1", true);
}
await pool.end();
`;

test.skipIf(INITDB === undefined || existsSync(PG) === false)(
  "the queries that Drizzle builds are held against their places",
  async () => {
    const config = await readConfig(join(SHOP, "ts-to-blood.config.ts"));
    const home = mkdtempSync(join(tmpdir(), "shop-drizzle-"));

    const sql = (names: readonly string[]) => {
      const capture = captured(home, names, DRIZZLE_DRIVER, DATABASES);

      // Opened in the copy, where Drizzle is installed and its types say what a database is.
      const app = openApp(config, join(dirname(capture), "source.json"), ["src/stock.ts"]);

      return gatesOf(app, {
        asked: ["src/stock.ts"],
        translated: new Set(),
        capture,
        verify: "cli.ts check src",
      }).findings.flatMap(({ layer, code, kind, about }) =>
        layer === "sql" ? [`${kind} ${code} ${about}`] : [],
      );
    };

    try {
      expect(sql(["shippedOf", "listed"])).toEqual([
        "error SQL_SHAPE_VARIES listed",
        "error SQL_NOT_REACHED unship",
        "error SQL_NOT_REACHED openOnly",
      ]);
      // With and without the filter two texts were seen; that these are all is for a person to see.
      // What each column is called, by Postgres and by the answer.

      const lines = linesOf(
        readFileSync(captured(home, ["listedBy"], DRIZZLE_DRIVER, DATABASES), "utf8"),
      );

      expect(lines.flatMap((one) => (one.kind === "selected" ? one.properties : []))).toEqual([
        "id",
      ]);
      expect(
        lines.flatMap((one) => (one.kind === "answered" ? (one.columns ?? []) : [])),
      ).toContain("id");

      expect(sql(["shippedOf", "listed", "listedBy", "unship", "openOnly", "openOnlyBy"])).toEqual([
        "warning SQL_SHAPE_VARIES listed",
        "warning SQL_SHAPE_VARIES openOnly",
      ]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
  180_000,
);

test.skipIf(INITDB === undefined || existsSync(PG) === false)(
  "a capture reads as Blood per procedure, and blood check accepts it",
  async () => {
    const config = await readConfig(join(SHOP, "ts-to-blood.config.ts"));
    const home = mkdtempSync(join(tmpdir(), "shop-sql-"));

    try {
      const capture = captured(home, ["ship", "find"]);
      const app = openApp(config, join(dirname(capture), "source.json"), ["src/orders.ts"]);

      const { procedures } = overviewOf(
        app,
        proceduresOf(app, new Set(["src/orders.ts"])),
        capturedFrom(linesOf(readFileSync(capture, "utf8"))),
        "cli.ts sql src",
      );

      expect(procedures.map((one) => one.name)).toEqual(["ordersRouter.ship", "ordersRouter.find"]);
      const [ship, find] = procedures;

      expect(ship?.blood).toContain("/// Writes orders.");
      expect(find?.blood).toContain("pub struct OrdersRouterFindOrdersRouter1Row");
      expect(find?.blood).toContain("select id from orders where id = $$1");

      if (existsSync(BLOOD) === false) return;
      const workspace = join(home, "blood");

      mkdirSync(join(workspace, "statements"), { recursive: true });
      writeFileSync(
        join(workspace, "workspace.blood"),
        'Workspace {\n    members: ["statements"]\n}\n',
      );
      writeFileSync(
        join(workspace, "statements/package.blood"),
        'Package { name: "statements", version: "0.1.0", caps: [] }\n',
      );

      for (const [at, { blood }] of procedures.entries())
        writeFileSync(
          join(workspace, `statements/p${at}.blood`),
          `namespace statements\n\n${blood}\n`,
        );

      run([BLOOD, "check"], { cwd: workspace });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
  180_000,
);
