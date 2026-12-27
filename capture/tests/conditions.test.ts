import { afterAll, beforeAll, expect, test } from "bun:test";
import pg from "pg";
import { conditionsOf } from "../src/conditions.ts";
import { Probes } from "../src/probe.ts";
import { alike } from "../src/rows.ts";
import { Session } from "../src/session.ts";
import { clusterUrl } from "./cluster.ts";

/** What the inputs do not show is found by itself, on a made-up warehouse of two owners. */

const NAME = `capture_conditions_${process.pid}`;

const admin = new pg.Client({ connectionString: clusterUrl() });

const client = new pg.Client({ connectionString: clusterUrl().replace(/postgres$/u, NAME) });

beforeAll(async () => {
  await admin.connect();
  await admin.query(`create database ${NAME}`);
  await client.connect();
  await client.query(`
    create type state as enum ('new', 'sent');
    create table owner (id text primary key);
    create table crate (id text primary key, owner_id text not null references owner,
      state state not null, weight integer not null, closed_at timestamptz);
    insert into owner values ('ann'), ('bob');
    insert into crate values ('a1', 'ann', 'new', 5, null), ('a2', 'ann', 'sent', 9, now()), ('b1', 'bob', 'new', 7, null), ('a3', 'ann', 'sent', 6, null);`);
});

afterAll(async () => {
  await client.end();
  await admin.query(`drop database ${NAME}`);
  await admin.end();
});

interface Case {
  readonly text: string;
  readonly values: readonly string[];
  readonly blood?: string;
}

async function probed(...cases: readonly Case[]) {
  const session = new Session(client);
  const probes = new Probes(session);
  await session.command("begin");

  for (const { text, values, blood } of cases)
    // oxlint-disable-next-line no-await-in-loop -- seq/resource/transaction: one connection asks them in turn
    await probes.probe(
      "one",
      { text, values },
      blood === undefined ? undefined : { text: blood, values },
    );

  const { rows } = await session.send({
    text: "select count(*)::text as n, max(owner_id) as o from crate",
    values: [],
  });

  await session.command("rollback");
  // Whatever was tried, the rows are as they were.
  expect(rows).toEqual([{ n: "4", o: "bob" }]);

  return {
    isUnread: probes.isUnread("one"),
    by: Object.fromEntries(
      probes.of("one").map(({ condition, shownBy }) => [condition.text, shownBy]),
    ),
    differences: probes.of("one").flatMap(({ difference }) => difference ?? []),
  };
}

const ONE = "select id from crate where owner_id = $1 and id = $2 and closed_at is null";

test("a condition that a request needs is shown by it, and the others by a row that is made", async () => {
  const { by } = await probed({ text: ONE, values: ["ann", "a1"] });

  expect(by).toEqual({
    "owner_id = $1": "made row",
    "id = $2": "input",
    "closed_at IS NULL": "made row",
  });
});

test("the input that has only the owner wrong shows it by itself", async () => {
  const { by } = await probed(
    { text: ONE, values: ["ann", "a1"] },
    { text: ONE, values: ["ann", "b1"] },
  );

  expect(by["owner_id = $1"]).toBe("input");
});

test("a Blood that forgets the owner is found with the made row, although each request is the same", async () => {
  const forgets =
    "select id from crate where $1::text is not null and id = $2 and closed_at is null";

  const { differences } = await probed({ text: ONE, values: ["ann", "a1"], blood: forgets });
  expect(differences).toEqual(["every row of TypeScript, and 1 more"]);
});

test("a guard of a write is asked alone, as a second request at the same moment would", async () => {
  const text =
    "update crate set weight = 1 where id = $1 and closed_at is null and state = 'new' returning id";

  const forgets = "update crate set weight = 1 where id = $1 and state = 'new' returning id";
  const { by, differences } = await probed({ text, values: ["a1"], blood: forgets });
  expect(by).toMatchObject({ "closed_at IS NULL": "made row", "state = 'new'": "made row" });
  expect(differences).toHaveLength(1);
});

test("a condition of a join, and of a query inside another one", async () => {
  const joined =
    "select c.id from crate c join owner o on o.id = c.owner_id and o.id = $1 where c.weight > $2";

  const { by } = await probed({ text: joined, values: ["ann", "6"] });
  expect(Object.values(by)).not.toContain("nothing");

  const inner =
    "select id from owner where exists (select 1 from crate c where c.owner_id = owner.id and c.closed_at is not null)";

  const { by: innerBy } = await probed({ text: inner, values: [] });
  expect(innerBy["c.closed_at IS NOT NULL"]).toBe("input");
});

test("nothing is said to be shown when no row ever matches", async () => {
  const { by } = await probed({ text: ONE, values: ["nobody", "nothing"] });
  expect(Object.values(by)).toEqual(["nothing", "nothing", "nothing"]);
});

test("a lock and a limit are conditions too", async () => {
  const text = "select id from crate where owner_id = $1 order by id limit 1 for update";
  const { by } = await probed({ text, values: ["ann"], blood: text.replace(" for update", "") });
  expect(by).toMatchObject({ "limit 1": "input", "for update": "input" });
});

test("a statement is the same after it was read and printed", async () => {
  const text = "delete from crate where id in ($1, $2) returning id";
  const { whole } = await conditionsOf(text);
  expect(whole.text.toLowerCase().replaceAll(/\s+/gu, " ")).toBe(text);
  expect((await probed({ text, values: ["a1", "b1"] })).isUnread).toBe(false);
});

test("a limit on what a unique key finds cannot matter", async () => {
  const { by } = await probed({ text: `${ONE} limit 1`, values: ["ann", "a1"] });
  expect(by["limit 1"]).toBe("key");
  const open = "select id from crate where owner_id = $1 and state = 'sent' and id > 'a2' limit 1";
  expect((await probed({ text: open, values: ["ann"] })).by["limit 1"]).toBe("nothing");
});

test("a condition that only Blood has is found by the row that it refuses", async () => {
  const typescript = {
    text: "select id from crate where id = $1 and closed_at is null",
    values: ["a1", "ann"],
  };

  const blood = {
    text: "select id from crate where id = $1 and closed_at is null and owner_id = $2",
    values: ["a1", "ann"],
  };

  const session = new Session(client);
  const probes = new Probes(session);
  await session.command("begin");
  await probes.probe("one", blood, { ...typescript, values: ["a1"] }, { side: "blood" });
  await session.command("rollback");

  expect(probes.of("one").map(({ condition, difference }) => [condition.text, difference])).toEqual(
    [
      ["id = $1", undefined],
      ["closed_at IS NULL", undefined],
      ["owner_id = $2", "TypeScript gives 1 rows, Blood 0"],
    ],
  );
});

test("a row that a key forbids is no reason to ask a person", async () => {
  const typescript = { text: "select id from crate where id = $1", values: ["a1"] };

  const blood = {
    text: "select c.id from crate c join owner o on o.id = $2 where c.id = $1",
    values: ["a1", "ann"],
  };

  const session = new Session(client);
  const probes = new Probes(session);
  await session.command("begin");
  await probes.probe("one", blood, typescript, { side: "blood" });
  await session.command("rollback");
  const join = probes.of("one").find(({ condition }) => condition.kind === "on");
  // Without the owner there is no crate of it either, so nobody can ask for one.
  expect(join?.isForbidden).toBe(true);
  expect(join?.difference).toBeDefined();
});

test("two columns with one name are both compared", async () => {
  const session = new Session(client);

  const { rows } = await session.send({
    text: "select c.id, o.id, count(*) from crate c join owner o on o.id = c.owner_id where c.id = 'a1' group by 1, 2",
    values: [],
  });

  expect(rows).toEqual([{ id: "a1", "id#2": "ann", count: "1" }]);
  const same = [{ id: "a1", owner: "ann", total: "1" }];
  expect(alike(rows, same, true)).toBe("Blood does not give the column id#2");
  expect(alike(rows, same, true, [[], ["owner"], []])).toBeUndefined();
  expect(alike(rows, [{ id: "a1", owner: "bob", total: "1" }], true, [[], ["owner"], []])).toBe(
    "row 1 has another `id#2`",
  );
});

test("the rows of a table are compared after every kind of write", async () => {
  const session = new Session(client);
  await session.command("begin");

  const left = async (text: string) => {
    const { error, after } = await session.attempt({ text, values: [] });

    return error ?? after.replaceAll(/=\w+/gu, "");
  };

  const upsert = "insert into owner values ('ann') on conflict (id) do update set id = excluded.id";
  expect(await left(upsert)).toBe("owner;");
  expect(await left("with d as (delete from crate returning id) select id from d")).toBe("crate;");
  expect(await left("select id from crate")).toBe("");
  await session.command("rollback");
});

test("SQL that cannot be read is said to be unread, and stops nothing", async () => {
  const { isUnread, by } = await probed({ text: "select id from crate where", values: [] });
  expect(isUnread).toBe(true);
  expect(by).toEqual({});
});
