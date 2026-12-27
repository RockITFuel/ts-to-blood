import { Client } from "pg";
import { conditionsOf } from "./conditions.ts";
import { inOrder } from "./in-order.ts";
import { madeFor } from "./probe.ts";
import type { Parameter, Statement } from "./statement.ts";
import { relationsIn, treeOf } from "./tree.ts";

/**
 * Two writers at once. A row lock, or a guard such as `and comment is not null` in the WHERE of a write, only matters when the
 * row changes after the request read it, so one request at a time never shows that it is missing. Here that is certain and not a
 * matter of luck: a second connection changes the rows that a captured statement touches and does not commit, the request runs
 * until Postgres says that it waits for that connection, and then the change is committed. Both sides have to answer and to
 * leave the same rows. Nobody writes these down: they come from every `for update`, `update` and `delete` that was captured.
 */

export interface Side {
  readonly name: string;
  /** The answer as one text, without what differs by itself. */
  readonly ask: (request: string) => Promise<string>;
}

export interface TwoWritersOptions {
  readonly url: string;
  /** What the first side sent, each with the request that it was sent for. */
  readonly statements: readonly Statement[];
  /** Puts the rows back as they are before a request. */
  readonly reset: () => Promise<void>;
  /** The rows after a request, as one text. */
  readonly rows: () => Promise<string>;
  readonly sides: readonly [Side, Side];
  /** How many requests with other values are tried per statement. */
  readonly requestsPerPlace?: number;
  /** How long a request gets to reach the lock. */
  readonly patienceMs?: number;
}

export interface Race {
  readonly place: string;
  readonly request: string;
  /** What the other writer did. */
  readonly change: string;
  /** Whether the request of each side stood still for the other writer. */
  readonly waited: readonly [boolean, boolean];
  /** Undefined when the two answered and wrote the same. */
  readonly difference: string | undefined;
}

export interface TwoWritersReport {
  readonly races: readonly Race[];
  /** Statements that no race made a request of the first side wait for: nothing is known of their lock or guard. */
  readonly unmet: readonly string[];
  /** Statements that lock rows in a way that is not raced here. */
  readonly skipped: readonly string[];
}

const LOCKS = /\bfor\s+(?:no\s+key\s+)?(?:update|share)\b|\bfor\s+key\s+share\b/iu;

const WRITES = /^\s*(?:update|delete)\b/iu;

const CONFLICT = /\bon\s+conflict\b[\s\S]*\bdo\s+update\b/iu;

interface Raced {
  readonly place: string;
  readonly text: string;
  readonly uses: readonly { readonly request: string; readonly parameters: readonly Parameter[] }[];
}

/** One entry per place in the source and text, with the first requests that found a row there with other values. */
export function placesToRace(statements: readonly Statement[], most: number): readonly Raced[] {
  const found = new Map<
    string,
    { place: string; text: string; uses: Map<string, Raced["uses"][number]> }
  >();

  for (const { site, text, parameters, request, rows, error } of statements) {
    if ((LOCKS.test(text) || WRITES.test(text)) === false || rows === 0 || error !== null) continue;
    const place = site ?? text.slice(0, 80);
    const key = `${place}\n${text}`;
    const entry = found.get(key) ?? { place, text, uses: new Map() };
    found.set(key, entry);
    const values = JSON.stringify(parameters);

    if (entry.uses.size < most && entry.uses.has(values) === false)
      entry.uses.set(values, { request, parameters });
  }

  return [...found.values()].map(({ place, text, uses }) => ({
    place,
    text,
    uses: [...uses.values()],
  }));
}

interface Change {
  readonly words: string;
  readonly text: string;
}

interface Column {
  readonly name: string;
  readonly type: string;
  readonly kind: string;
}

const COLUMNS = `select a.attname as name, format_type(a.atttypid, a.atttypmod) as type, t.typtype::text as kind
  from pg_attribute a join pg_type t on t.oid = a.atttypid
  where a.attrelid = to_regclass($1) and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
    and not exists (select 1 from pg_index i where i.indrelid = a.attrelid and i.indisprimary and a.attnum = any(i.indkey))
  order by a.attnum`;

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** The rows that the statement touches, by their places, and every change that another writer could make to them. */
async function changesFor(
  db: Client,
  text: string,
  parameters: readonly Parameter[],
): Promise<{ readonly table: string; readonly places: string[]; readonly changes: Change[] }[]> {
  const relations = relationsIn(await treeOf(text));
  const targets = WRITES.test(text) ? relations.slice(0, 1) : relations;
  const { conditions } = await conditionsOf(text);

  const tables: { table: string; places: string[]; changes: Change[] }[] = [];

  await inOrder(targets, async ({ table, alias }) => {
    const printed = await conditions[0]?.rowsOf(alias);

    const { rows } = await db.query<{ place: string }>(
      printed === undefined
        ? { text: `select ctid::text as place from ${quoted(table)}` }
        : {
            text: printed.text,
            values: printed.numbers.map((number) => parameters[number - 1] ?? null),
          },
    );

    if (rows.length === 0) return;
    const columns = await db.query<Column>(COLUMNS, [quoted(table)]);
    const where = "ctid = any($1::tid[])";

    const changes = columns.rows.flatMap(({ name, type, kind }) =>
      madeFor(quoted(name), type, kind).map((value) => ({
        words: `${table}.${name} = ${value}`,
        text: `update ${quoted(table)} set ${quoted(name)} = (${value}) where ${where} and ${quoted(name)} is distinct from (${value})`,
      })),
    );

    changes.push({
      words: `delete from ${table}`,
      text: `delete from ${quoted(table)} where ${where}`,
    });
    tables.push({ table, places: rows.map(({ place }) => place), changes });
  });

  return tables;
}

const WAITS = `select exists (select 1 from pg_stat_activity a where $1::int = any (pg_blocking_pids(a.pid))) as waits`;

interface Ran {
  readonly waited: boolean;
  readonly answer: string;
  readonly rows: string;
}

/** `undefined` when the change cannot be made: a key or a check of the table forbids it, or it changes nothing. */
async function race(
  { reset, rows, patienceMs = 3000 }: TwoWritersOptions,
  other: Client,
  watcher: Client,
  side: Side,
  request: string,
  change: Change,
  places: readonly string[],
): Promise<Ran | undefined> {
  await reset();
  await other.query("begin");
  let answering: Promise<string> | undefined;

  try {
    const done = await other.query(change.text, [places]).catch(() => undefined);

    if (done === undefined || done.rowCount === 0) return undefined;
    const { rows: own } = await other.query<{ pid: number }>("select pg_backend_pid() as pid");
    let isAnswered = false;
    answering = side.ask(request).finally(() => {
      isAnswered = true;
    });
    const until = Date.now() + patienceMs;

    const hasWaited = async (): Promise<boolean> => {
      if (isAnswered || Date.now() >= until) return false;
      const seen = await watcher.query<{ waits: boolean }>(WAITS, [own[0]?.pid]);

      if (seen.rows[0]?.waits === true) return true;
      await Bun.sleep(10);

      return hasWaited();
    };

    const waited = await hasWaited();
    await other.query("commit");
    const answer = await answering;

    return { waited, answer, rows: await rows() };
  } finally {
    await other.query("rollback");
    await answering?.catch(() => "");
  }
}

const shortened = (text: string) => (text.length > 400 ? `${text.slice(0, 400)}…` : text);

/** Where two texts begin to differ, with a little before it. */
function firstDifference(one: string, other: string): string {
  let at = 0;

  while (at < one.length && one[at] === other[at]) at += 1;
  const from = Math.max(0, at - 80);

  return `${shortened(one.slice(from))}  |  ${shortened(other.slice(from))}`;
}

function differenceOf(first: Ran, second: Ran, names: readonly [string, string]) {
  if (first.answer !== second.answer)
    return `answers of ${names.join(" and ")}: ${firstDifference(first.answer, second.answer)}`;

  if (first.rows !== second.rows)
    return `rows of ${names.join(" and ")}: ${firstDifference(first.rows, second.rows)}`;

  return undefined;
}

export async function twoWriters(options: TwoWritersOptions): Promise<TwoWritersReport> {
  const { url, statements, sides, reset, requestsPerPlace = 3 } = options;
  const other = new Client({ connectionString: url });
  const watcher = new Client({ connectionString: url });
  await other.connect();
  await watcher.connect();
  const races: Race[] = [];
  const unmet: string[] = [];

  const skipped = [
    ...new Set(statements.flatMap(({ site, text }) => (CONFLICT.test(text) ? [site ?? text] : []))),
  ];

  try {
    await inOrder(placesToRace(statements, requestsPerPlace), async ({ place, text, uses }) => {
      let hasMet = false;

      await inOrder(uses, async ({ request, parameters }) => {
        await reset();
        const tables = await changesFor(watcher, text, parameters);

        await inOrder(tables, async ({ places, changes }) => {
          await inOrder(changes, async (change) => {
            const first = await race(options, other, watcher, sides[0], request, change, places);

            if (first === undefined) return;
            const second = await race(options, other, watcher, sides[1], request, change, places);

            if (second === undefined) return;
            hasMet ||= first.waited;

            races.push({
              place,
              request,
              change: change.words,
              waited: [first.waited, second.waited],
              difference: differenceOf(first, second, [sides[0].name, sides[1].name]),
            });
          });
        });
      });

      if (hasMet === false) unmet.push(place);
    });
  } finally {
    await other.end();
    await watcher.end();
  }

  return { races, unmet, skipped };
}
