import { type Condition, conditionsOf, type Taken } from "./conditions.ts";
import { inOrder } from "./in-order.ts";
import { differenceOf, type Names } from "./rows.ts";
import type { Asked, Outcome, Session } from "./session.ts";
import type { Parameter } from "./statement.ts";
import type { Printed } from "./tree.ts";

/**
 * Finds what the inputs do not show. Each condition of a statement is left out once: when no request then
 * gives other rows, a Blood without it would pass as well. For such a one a row is made that agrees in
 * all but this condition, and both sides are asked again, the statement alone. A check before it in the
 * same request can hide a condition for ever, and a second request at the same moment would not.
 */

export type ShownBy =
  /** A request that was sent. */
  | "input"
  /** Only a row that was made for it. */
  | "made row"
  /** It cannot matter: a limit on what a unique key finds once at most. */
  | "key"
  | "nothing";

export interface Probed {
  readonly condition: Condition;
  shownBy: ShownBy;
  /** The condition with its values, in the first request that came here. */
  readonly values: readonly Parameter[];
  /** What was changed in a row that matches, for the one that was made. */
  made: string | undefined;
  /** How often a row was tried in vain: other requests seldom help, and each try takes time. */
  tries: number;
  /** The row breaks a key or a check of the table, so it can never be there. */
  isForbidden: boolean;
  /** With that row Blood does something else than TypeScript. */
  difference: string | undefined;
}

const TYPE = `select format_type(a.atttypid, a.atttypmod) as type, t.typtype::text as kind
  from pg_attribute a join pg_type t on t.oid = a.atttypid
  where a.attrelid = to_regclass($1) and a.attname = $2`;

/** Other values for a column, the likely ones first. One is enough, and which one fits only shows by trying. */
function othersFor(table: string, column: string, type: string, kind: string): readonly string[] {
  // A value that another row has already passes every check of the table.
  const known = `(select o.${column} from "${table}" o where o.${column} is distinct from "${table}".${column} order by 1 limit 1)`;

  return [known, ...madeFor(column, type, kind)];
}

export function madeFor(column: string, type: string, kind: string): readonly string[] {
  if (kind === "e")
    return [
      `(select e from unnest(enum_range(null::${type})) e where e is distinct from ${column} limit 1)`,
      "null",
    ];

  if (/^(?:text|character)/u.test(type)) return [`coalesce(${column}, '') || '~'`, "null"];

  if (/^(?:smallint|integer|bigint|numeric|real|double)/u.test(type))
    return [`coalesce(${column}, 0) + 1`, `coalesce(${column}, 0) - 1`, "null"];

  if (type === "boolean") return [`not coalesce(${column}, false)`];

  if (/^(?:timestamp|date)/u.test(type))
    return [
      `coalesce(${column} + interval '1 day', now())`,
      `${column} - interval '1000 days'`,
      `${column} + interval '1000 days'`,
      "null",
    ];

  return type === "uuid" ? ["gen_random_uuid()", "null"] : ["null"];
}

const askedFor = ({ text, numbers }: Printed, values: readonly Parameter[]): Asked => ({
  text,
  values: numbers.map((number) => values[number - 1] ?? null),
});

const UNIQUE = `select array_to_string(array_agg(a.attname order by a.attname), ',') as columns
  from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
  where i.indrelid = to_regclass($1) and i.indisunique and i.indpred is null and i.indexprs is null
  group by i.indexrelid`;

/** Whose conditions are left out. The other side is then asked with the row that was made. */
export type Side = "typescript" | "blood";

const MOST_TRIES = 2;

const MOST_ROWS = 8;

export interface ProbeOptions {
  readonly side?: Side;
  readonly names?: Names | undefined;
}

export class Probes {
  readonly #session: Session;
  readonly #known = new Map<string, readonly Probed[]>();
  readonly #types = new Map<string, readonly [type: string, kind: string]>();
  readonly #unread = new Set<string>();
  /** What the other texts of a place did for a condition; without a statement of Blood one of them is enough. */
  readonly #tried = new Map<string, { isShown: boolean; tries: number }>();
  /** Taking a text apart is most of the work, and a request sends the same one again. */
  readonly #taken = new Map<string, Promise<Taken>>();

  constructor(session: Session) {
    this.#session = session;
  }

  of(key: string): readonly Probed[] {
    return this.#known.get(key) ?? [];
  }

  /** The texts that say something else when they are printed again: their conditions were not looked at. */
  isUnread(key: string): boolean {
    return this.#unread.has(key);
  }

  /** `key` is one for all texts that only differ in the length of a list. */
  async probe(
    key: string,
    own: Asked,
    other: Asked | undefined,
    { side = "typescript", names = [] }: ProbeOptions = {},
  ): Promise<void> {
    const taken = this.#taken.get(own.text) ?? conditionsOf(own.text);
    this.#taken.set(own.text, taken);
    const read = await taken.catch(() => undefined);

    // SQL that Postgres cannot read either: the comparison of the rows says so with its error.
    if (read === undefined) {
      this.#unread.add(key);

      return;
    }

    const { whole: again, conditions } = read;

    const probed =
      this.#known.get(key) ??
      conditions.map((condition): Probed => ({
        condition,
        values: own.values,
        shownBy: "nothing",
        made: undefined,
        tries: 0,
        isForbidden: false,
        difference: undefined,
      }));

    this.#known.set(key, probed);

    // That Blood needs its own condition says nothing of TypeScript: for that side only a row that is made does.
    const left = probed.filter(({ shownBy, made }) =>
      side === "blood" ? made === undefined : shownBy !== "input" && shownBy !== "key",
    );

    if (left.length === 0) return;
    const whole = await this.#session.attempt(own);

    if (whole.error !== undefined) return;

    if (isSame(whole, await this.#session.attempt(askedFor(again, own.values))) === false) {
      this.#unread.add(key);

      return;
    }

    await inOrder(left, async (one) => {
      const condition = conditions[probed.indexOf(one)];

      if (condition === undefined) return;
      const same = `${key.split("\n")[0]} ${condition.text.replaceAll(/\$\d+/gu, "$")}`;
      const elsewhere = this.#tried.get(same) ?? { isShown: false, tries: 0 };
      this.#tried.set(same, elsewhere);

      if (condition.kind === "limit" && (await this.#findsOne(condition, conditions))) {
        one.shownBy = "key";

        return;
      }

      const without = askedFor(condition.without, own.values);

      if (isOther(whole, await this.#session.attempt(without))) {
        one.shownBy = "input";
        elsewhere.isShown = true;

        if (side === "typescript") return;
      }

      // A row can only be made from one that every condition lets through.
      if (one.made === undefined && whole.count > 0 && one.tries < MOST_TRIES) {
        if (other === undefined && (elsewhere.isShown || elsewhere.tries >= MOST_TRIES)) return;
        one.tries += 1;
        elsewhere.tries += 1;
        await this.#withMadeRow(one, condition, { own, without, other, side, names });
        elsewhere.isShown ||= one.made !== undefined;
      }
    });
  }

  async #withMadeRow(
    one: Probed,
    condition: Condition,
    { own, without, other: opposite, side, names }: Sides,
  ): Promise<void> {
    await inOrder(condition.columns, async ({ table, alias, name }) => {
      if (alias === undefined || one.made !== undefined) return;
      const [type, kind] = await this.#typeOf(table, name);
      const column = `"${name}"`;

      const found = await this.#placesOf(await condition.rowsOf(alias), own.values);

      // A query inside another one can lean on it, and then any row can be the one: each is tried alone.
      const groups =
        found === undefined ? (await this.#someOf(table)).map((place) => [place]) : [found];

      const others = othersFor(table, column, type, kind);

      // A row that can be there says more, so those come first.
      const tries = [false, true].flatMap((isForbidden) =>
        others.flatMap((other) => groups.map((places) => ({ other, places, isForbidden }))),
      );

      await inOrder(tries, async ({ other, places, isForbidden }) => {
        if (one.made !== undefined) return;

        await this.#session.undone(async () => {
          if (isForbidden)
            await this.#session.command("set local session_replication_role = replica");

          const values = [`{${places.map((place) => `"${place}"`).join()}}`];
          const text = `update "${table}" set ${column} = ${other} where ctid::text = any ($1::text[])`;
          const { error, count } = await this.#session.attempt({ text, values }, true);

          if (error !== undefined || count === 0) return;
          const whole = await this.#session.attempt(own);

          if (isOther(whole, await this.#session.attempt(without)) === false) return;
          one.shownBy = "made row";
          one.isForbidden = isForbidden;
          one.made = `${table}.${name} ${other === "null" ? "is empty" : "is another one"}`;

          if (opposite === undefined) return;
          const answer = await this.#session.attempt(opposite);

          one.difference =
            side === "typescript"
              ? differenceOf(whole, answer, own.text, names)
              : differenceOf(answer, whole, opposite.text, names);
        });
      });
    });
  }

  async #someOf(table: string): Promise<readonly string[]> {
    const text = `select ctid::text as place from "${table}" limit ${MOST_ROWS}`;
    const { rows } = await this.#session.send({ text, values: [] });

    return rows.flatMap(({ place }) => place ?? []);
  }

  async #placesOf(
    finding: Printed,
    values: readonly Parameter[],
  ): Promise<readonly string[] | undefined> {
    const { rows, error } = await this.#session.attempt(askedFor(finding, values));

    return error === undefined
      ? rows.flatMap(({ place }) => (place === null || place === undefined ? [] : [place]))
      : undefined;
  }

  /** Whether the equalities beside a limit are a unique key of the one table that it is about. */
  async #findsOne(limit: Condition, conditions: readonly Condition[]): Promise<boolean> {
    const equal = conditions.filter(({ query, isEqual }) => isEqual && query === limit.query);
    const beside = conditions.filter(({ query }) => query === limit.query);
    const tables = new Set(beside.flatMap(({ columns }) => columns.map(({ table }) => table)));
    const [table] = tables;

    if (table === undefined || tables.size > 1 || beside.some(({ kind }) => kind === "on"))
      return false;
    const names = new Set(equal.flatMap(({ columns }) => columns.map(({ name }) => name)));
    const { rows } = await this.#session.send({ text: UNIQUE, values: [`"${table}"`] });

    return rows.some(({ columns }) =>
      (columns ?? "?").split(",").every((column) => names.has(column)),
    );
  }

  async #typeOf(table: string, column: string): Promise<readonly [string, string]> {
    const key = `${table}.${column}`;
    const known = this.#types.get(key);

    if (known !== undefined) return known;
    const { rows } = await this.#session.send({ text: TYPE, values: [`"${table}"`, column] });
    const type = [rows[0]?.["type"] ?? "", rows[0]?.["kind"] ?? ""] as const;
    this.#types.set(key, type);

    return type;
  }
}

interface Sides {
  readonly own: Asked;
  readonly without: Asked;
  readonly other: Asked | undefined;
  readonly side: Side;
  readonly names: Names;
}

const isSame = (one: Outcome, other: Outcome): boolean =>
  one.error === other.error &&
  one.count === other.count &&
  one.after === other.after &&
  JSON.stringify(one.rows) === JSON.stringify(other.rows);

/** A statement that Postgres refuses without the condition says nothing about the condition. */
const isOther = (whole: Outcome, without: Outcome): boolean =>
  whole.error === undefined && without.error === undefined && isSame(whole, without) === false;
