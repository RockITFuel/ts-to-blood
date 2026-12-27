import type { Statement } from "../capture/src/statement.ts";
import type { TwoWritersOptions, TwoWritersReport } from "../capture/src/two-writers.ts";

/**
 * The race of `capture/src/two-writers.ts` for one procedure, and what of it that race does not reach. A write or a lock that
 * no race stood on is named, and is never a pass: a plain insert, an upsert, `on conflict do nothing`, a write inside `with`.
 */

/** What a porter gives: the two servers and the rows of their comparison. */
export type Harness = Pick<TwoWritersOptions, "url" | "sides" | "reset" | "rows" | "patienceMs">;

const WRITES_OR_LOCKS =
  /\b(?:insert\s+into|delete\s+from|update)\b|\bfor\s+(?:no\s+key\s+)?(?:update|share)\b|\bfor\s+key\s+share\b/iu;

const WHY: readonly (readonly [RegExp, string])[] = [
  [/\bon\s+conflict\b[\s\S]*\bdo\s+update\b/iu, "`on conflict do update` is not raced"],
  [/\bon\s+conflict\b/iu, "`on conflict do nothing` is not raced"],
  [/^\s*insert\b/iu, "an insert is not raced: nothing is there yet for another writer to change"],
  [/^\s*with\b/iu, "a write inside `with` is not raced"],
];

export interface NotRaced {
  /** `src/orders.ts:20` */
  readonly place: string;
  readonly why: string;
}

const placeOf = ({ site, text }: Statement) =>
  site === null ? text.slice(0, 60) : site.slice(0, site.lastIndexOf(":"));

export function notRaced(
  statements: readonly Statement[],
  { races, unmet }: TwoWritersReport,
): readonly NotRaced[] {
  const raced = new Set(races.map(({ place }) => place.slice(0, place.lastIndexOf(":")) || place));

  const waiting = new Set(unmet.map((place) => place.slice(0, place.lastIndexOf(":")) || place));
  const found = new Map<string, NotRaced>();

  for (const statement of statements) {
    if (WRITES_OR_LOCKS.test(statement.text) === false) continue;
    const place = placeOf(statement);
    const known = WHY.find(([matches]) => matches.test(statement.text))?.[1];

    if (waiting.has(place))
      found.set(place, {
        place,
        why: "no race made it wait: nothing is known of its lock or guard",
      });
    else if (known !== undefined || raced.has(place) === false)
      found.set(place, { place, why: known ?? "no captured request found a row to race on" });
  }

  return [...found.values()];
}

/** 1: the two sides answered or wrote differently. 2: something was not raced. 0: all of it was, and nothing differed. */
export function statusOf(report: TwoWritersReport, open: readonly NotRaced[]): 0 | 1 | 2 {
  if (report.races.some(({ difference }) => difference !== undefined)) return 1;

  return open.length > 0 || report.races.length === 0 ? 2 : 0;
}
