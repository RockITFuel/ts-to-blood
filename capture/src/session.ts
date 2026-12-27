import type { Client } from "pg";
import { inOrder } from "./in-order.ts";
import type { Cell, Row } from "./rows.ts";
import type { Parameter } from "./statement.ts";
import { changedBy, relationsIn, treeOf } from "./tree.ts";

/** One connection on which a statement can be tried and undone, with all that it leaves behind. */

export interface Asked {
  readonly text: string;
  readonly values: readonly Parameter[];
}

export interface Outcome {
  readonly rows: readonly Row[];
  readonly count: number;
  readonly error: string | undefined;
  /** What it left: every row of the tables it writes, and every row and number that it locked. */
  readonly after: string;
}

interface Answer {
  readonly rows: readonly Row[];
  readonly rowCount: number | null;
}

/** Values stay the text of Postgres, for both sides. */
const RAW = { getTypeParser: () => (value: string) => value };

export const isLock = (text: string) =>
  /\bfor\s+(?:no\s+key\s+)?(?:update|share)\b|\bfor\s+key\s+share\b|\bpg_\w*advisory\w*lock/iu.test(
    text,
  );

interface Tables {
  readonly changed: readonly string[];
  readonly all: readonly string[];
}

export class Session {
  readonly #client: Client;
  readonly #tables = new Map<string, Tables>();

  constructor(client: Client) {
    this.#client = client;
  }

  /** How many questions went to Postgres: that is where the time goes. */
  asked = 0;

  async command(text: string): Promise<void> {
    this.asked += 1;
    await this.#client.query(text);
  }

  /** As lists and not as objects: two columns can have one name, and an object would lose the first. */
  async send({ text, values }: Asked): Promise<Answer> {
    this.asked += 1;

    const { fields, rows, rowCount } = await this.#client.query<Cell[]>({
      text,
      values: [...values],
      types: RAW,
      rowMode: "array",
    });

    const names: string[] = [];

    for (const { name } of fields)
      names.push(names.includes(name) ? `${name}#${names.length + 1}` : name);

    return {
      rowCount,
      rows: rows.map((cells) =>
        Object.fromEntries(names.map((name, index) => [name, cells[index] ?? null])),
      ),
    };
  }

  /** Tries a statement; `isKept` says whether what it did stays. A refused one never leaves anything. */
  async attempt(asked: Asked, isKept = false): Promise<Outcome> {
    await this.command("savepoint attempt");

    try {
      const { changed, all } = await this.#tablesIn(asked.text);
      const locks = isLock(asked.text) ? all : undefined;
      const before = locks === undefined ? undefined : await this.#lockedIn(locks);
      const { rows, rowCount } = await this.send(asked);

      const locked =
        locks === undefined || before === undefined
          ? ""
          : changedIn(before, await this.#lockedIn(locks));

      const written = await this.#rowsOf(changed);
      await this.command(isKept ? "release attempt" : "rollback to attempt");

      return { rows, count: rowCount ?? 0, error: undefined, after: written + locked };
    } catch (error) {
      await this.command("rollback to attempt");
      const message = error instanceof Error ? error.message : String(error);

      return { rows: [], count: 0, error: message, after: "" };
    }
  }

  /** Works on other rows for a while, and puts them back whatever happens. */
  async undone<Found>(work: () => Promise<Found>): Promise<Found> {
    await this.command("savepoint changed");

    try {
      return await work();
    } finally {
      await this.command("rollback to changed");
    }
  }

  async #tablesIn(text: string): Promise<Tables> {
    const known = this.#tables.get(text);

    if (known !== undefined) return known;
    const tree = await treeOf(text);
    const all = [...new Set(relationsIn(tree).map(({ table }) => table))];
    const found = { changed: changedBy(tree), all };
    this.#tables.set(text, found);

    return found;
  }

  async #rowsOf(tables: readonly string[]): Promise<string> {
    let all = "";

    await inOrder(tables, async (table) => {
      const { rows } = await this.send({
        text: `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as rows from "${table}" t`,
        values: [],
      });

      all += `${table}=${rows[0]?.["rows"]};`;
    });

    return all;
  }

  /** A lock on a row stands in the row itself, and one on a number in the table of all locks. */
  async #lockedIn(tables: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const found = new Map<string, string>();

    await inOrder(tables, async (table) => {
      const { rows } = await this.send({
        text: `select ctid::text as place, xmax::text as lock from "${table}"`,
        values: [],
      });

      for (const { place, lock } of rows) found.set(`${table} ${place}`, lock ?? "");
    });

    const { rows } = await this.send({
      text: `select concat_ws(' ', classid, objid, objsubid, mode) as number from pg_locks
        where locktype = 'advisory' and pid = pg_backend_pid()`,
      values: [],
    });

    for (const { number } of rows) found.set(`number ${number}`, "held");

    return found;
  }
}

const changedIn = (before: ReadonlyMap<string, string>, now: ReadonlyMap<string, string>): string =>
  [...now]
    .flatMap(([place, lock]) => (before.get(place) === lock ? [] : [`locks ${place};`]))
    .toSorted()
    .join("");
