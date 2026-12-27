import { isObject, isString } from "effect/Predicate";
import type { Outcome } from "./session.ts";

/** Rows of two statements that mean the same and are written in another way. */

export type Cell = string | null;

export type Row = Readonly<Record<string, Cell>>;

const MOMENT = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}(?::?\d{2})?)$/u;

/** `2026-01-01 00:00:00.123+00` and `2026-01-01T00:00:00.123Z` are one moment, in milliseconds. */
function moment(text: string): string | undefined {
  if (MOMENT.test(text) === false) return undefined;
  const at = Date.parse(text.replace(" ", "T").replace(/([+-]\d{2})$/u, "$1:00"));

  return Number.isNaN(at) ? undefined : new Date(at).toISOString();
}

type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

/** The keys of an object have no order in a `jsonb`. */
const ordered = (value: Json): Json => {
  if (Array.isArray(value)) return value.map(ordered);

  if (isObject(value) === false) return value;

  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([one], [other]) => (one < other ? -1 : 1))
      .map(([key, inner]) => [key, ordered(inner)]),
  );
};

function plain(cell: Json | undefined): Cell {
  if (cell === null || cell === undefined) return null;

  if (isString(cell) === false) return JSON.stringify(ordered(cell));
  const at = moment(cell);

  if (at !== undefined) return at;

  if (/^\s*[[{]/u.test(cell) === false) return cell;

  try {
    const read: Json = JSON.parse(cell);

    return JSON.stringify(ordered(read));
  } catch {
    return cell;
  }
}

const snake = (key: string) => key.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`);

const byColumn = (row: Readonly<Record<string, Json>>) =>
  Object.fromEntries(Object.entries(row).map(([key, value]) => [snake(key), value]));

/**
 * Blood can give a row as a document, `item`, and a list as one row, `items`. Their keys can be the
 * names of the properties in TypeScript, where a row has those of the columns.
 */
export function unfolded(rows: readonly Row[]): readonly Readonly<Record<string, Json>>[] {
  const [only, ...more] = rows;
  const [name, ...others] = Object.keys(only ?? {});
  const document = only?.[name ?? ""];

  if (more.length > 0 || others.length > 0 || (name !== "items" && name !== "item")) return rows;

  if (document === null || document === undefined) return [];
  const read = JSON.parse(document);

  return name === "item" ? [byColumn(read)] : read.map(byColumn);
}

/** For each column of TypeScript, in order, the names that Blood can have for it. */
export type Names = readonly (readonly string[])[];

/** A count has no name of its own, so the one column that is left on both sides is the same one. */
function pairs(own: readonly string[], theirs: readonly string[], names: Names) {
  const found = own.map((column, index) =>
    [column, ...(names[index] ?? [])].find((name) => theirs.includes(name)),
  );

  const open = theirs.filter((name) => found.includes(name) === false);

  return found.map((name) =>
    name === undefined && open.length === 1 && found.filter((one) => one === undefined).length === 1
      ? open[0]
      : name,
  );
}

/** The rows by the columns that TypeScript asks for: Blood may give more, and never less. */
export function alike(
  typescript: readonly Row[],
  blood: readonly Row[],
  hasOrder: boolean,
  names: Names = [],
): string | undefined {
  const others = unfolded(blood);
  const columns = Object.keys(typescript[0] ?? {});

  const theirColumns = pairs(columns, Object.keys(others[0] ?? {}), names);

  const lacking = columns.find(
    (_, index) => others[0] !== undefined && theirColumns[index] === undefined,
  );

  if (lacking !== undefined) return `Blood does not give the column ${lacking}`;

  const texts = (
    rows: readonly Readonly<Record<string, Json>>[],
    from: readonly (string | undefined)[],
  ) => {
    const all = rows.map((row) => JSON.stringify(from.map((column) => plain(row[column ?? ""]))));

    return hasOrder ? all : all.toSorted();
  };

  const [ours, theirs] = [texts(typescript, columns), texts(others, theirColumns)];

  if (ours.length < theirs.length && ours.every((row) => theirs.includes(row)))
    return `every row of TypeScript, and ${theirs.length - ours.length} more`;

  if (ours.length !== theirs.length)
    return `TypeScript gives ${ours.length} rows, Blood ${theirs.length}`;

  const at = ours.findIndex((row, index) => row !== theirs[index]);

  if (at === -1) return undefined;

  const [one, other] = [ours[at], theirs[at]].map((row): readonly Cell[] =>
    JSON.parse(row ?? "[]"),
  );

  const column = columns.find((_, index) => one?.[index] !== other?.[index]);

  return hasOrder && ours.toSorted().join() === theirs.toSorted().join()
    ? "the same rows in another order"
    : `row ${at + 1} has another \`${column}\``;
}

/** What it left is not the same, although it gave the same rows. */
export const LEFT_BEHIND = "other rows in the table, or other locks";

/** A write without a RETURNING says how many rows it touched; a document can hold no row at all. */
export const countOf = ({ rows, count }: Outcome) =>
  rows.length === 0 ? count : unfolded(rows).length;

export function differenceOf(
  own: Outcome,
  other: Outcome,
  text: string,
  names: Names = [],
): string | undefined {
  if (own.error !== undefined || other.error !== undefined)
    return own.error === other.error
      ? undefined
      : `TypeScript: ${own.error ?? "no error"}; Blood: ${other.error ?? "no error"}`;

  const inRows = alike(own.rows, other.rows, /\border\s+by\b/iu.test(text), names);

  return inRows ?? (own.after === other.after ? undefined : LEFT_BEHIND);
}
