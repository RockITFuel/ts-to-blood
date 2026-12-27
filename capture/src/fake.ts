import { isString } from "effect/Predicate";
import type { QueryConfig, QueryResult } from "pg";
import type { AsksPostgres, Rest } from "./driver.ts";

/**
 * A driver without a Postgres: it takes every statement and answers with rows made from the types of the
 * columns. It shows what is sent, in a second and without a row of anybody. A branch that hangs on what a
 * row says is only reached when the answer happens to say it, and nothing of it compares rows.
 */

export interface AnswerColumn {
  readonly name: string;
  readonly type: string;
  readonly notNull: boolean;
  /** The values that an enum has. */
  readonly labels: readonly string[];
}

export interface FakeAnswers {
  /** The columns that a text gives, or `undefined` when nobody knows them. */
  readonly columnsOf: (text: string) => readonly AnswerColumn[] | undefined;
  /** How many rows each query finds. */
  readonly rows: number;
  /** Whether a column that can be empty is. */
  readonly isSparse: boolean;
  /** What a column has instead, by its name; a JSON one as its text. */
  readonly instead?: Readonly<Record<string, string>>;
  /** The query that finds nothing, counted from 0: the branch behind "not found" of each one by one. */
  readonly emptyAt?: number;
}

/** What `pg` makes of a column by itself; moments and long numbers stay a text. */
type Cell = string | number | boolean | null | object;

const parsed = (type: string, text: string): Cell => {
  if (/^(?:small)?int(?:eger|2|4)?$|^serial|^real$|^double|^float/u.test(type)) return Number(text);

  if (type.startsWith("bool")) return text === "t";

  return /^jsonb?$/u.test(type) ? JSON.parse(text) : text;
};

const BY_TYPE: readonly (readonly [RegExp, (row: number) => string])[] = [
  [/^(?:small|big)?int|^integer|^serial/u, (row) => String(row + 1)],
  [/^numeric|^real|^double|^decimal/u, (row) => `${row + 1}.5`],
  [/^bool/u, () => "t"],
  [/^jsonb?$/u, () => "[]"],
  [/^timestamp/u, (row) => `2026-01-0${(row % 9) + 1} 10:00:00+00`],
  [/^date$/u, (row) => `2026-01-0${(row % 9) + 1}`],
  [/^uuid$/u, (row) => `00000000-0000-4000-8000-00000000000${row % 10}`],
  [/\[\]$/u, () => "{}"],
];

function cellOf(column: AnswerColumn, row: number, answers: FakeAnswers): Cell {
  const { instead = {}, isSparse } = answers;
  const own = instead[column.name];

  if (own !== undefined) return parsed(column.type, own);

  if (column.notNull === false && isSparse) return null;

  if (column.labels[0] !== undefined) return column.labels[0];
  const made = BY_TYPE.find(([type]) => type.test(column.type))?.[1];

  return parsed(column.type, made?.(row) ?? `${column.name}-${row + 1}`);
}

const RUNS = /^\s*(?:select|with|insert|update|delete)\b/iu;

/** Two classes, for a wrapped driver has both: Drizzle takes a client out of a pool for a transaction. */
export function fakeDriver(answers: FakeAnswers) {
  let asked = 0;

  const answerTo = (given: QueryConfig | string): QueryResult => {
    const text = isString(given) ? given : given.text;
    const columns = RUNS.test(text) ? (answers.columnsOf(text) ?? []) : [];
    const isArray = isString(given) === false && "rowMode" in given && given.rowMode === "array";

    const isEmpty = columns.length === 0 || asked === answers.emptyAt;

    if (columns.length > 0) asked += 1;

    const rows = Array.from({ length: isEmpty ? 0 : answers.rows }, (_, row) => {
      const cells = columns.map((column) => cellOf(column, row, answers));

      return isArray
        ? cells
        : Object.fromEntries(columns.map(({ name }, index) => [name, cells[index] ?? null]));
    });

    return { command: "", oid: 0, fields: [], rowCount: rows.length, rows };
  };

  class FakeClient implements AsksPostgres {
    async query(given: QueryConfig | string, ..._rest: Rest): Promise<QueryResult> {
      return answerTo(given);
    }

    on(): this {
      return this;
    }

    off(): this {
      return this;
    }

    release(): void {}
  }

  class FakePool implements AsksPostgres {
    readonly #client = new FakeClient();

    async query(given: QueryConfig | string, ...rest: Rest): Promise<QueryResult> {
      return this.#client.query(given, ...rest);
    }

    async connect(): Promise<FakeClient> {
      return this.#client;
    }
  }

  return { Client: FakeClient, Pool: FakePool };
}
