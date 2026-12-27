import type { Finding } from "../cli/check/format.ts";
import type { Claim } from "./model.ts";

/**
 * TypeScript filters its rows, and the prover asks a filter of the statement. Where the two are not the same somebody loses
 * rows or gains them. Which of the two is right is for a person: the tool never takes the narrower one in silence.
 */

/** One condition on the rows. Without a claim it is a condition that the app has no name for. */
export interface Condition {
  readonly claim: string | null;
  /** What it is held to: `caller.teamId`. */
  readonly value: string;
}

export interface Filters {
  readonly typescript: readonly Condition[];
  /** What the prover demands before it takes the statement. */
  readonly demanded: readonly Condition[];
  /** Where TypeScript filters: `src/teams.ts`, 12. */
  readonly file: string;
  readonly line: number;
  readonly column: number;
  /** The query or the function that it is about. */
  readonly inside: string;
  /** Who was found to lose or to gain rows; empty when nobody worked that out. */
  readonly loses: readonly string[];
  readonly gains: readonly string[];
  /**
   * What showed the lost row: a request, or only a row that was made for it. A made row proves that such a row would be lost,
   * and not that anybody has one. Left out when nobody ran anything.
   */
  readonly shown?: { readonly by: "request" | "made row" | "nothing"; readonly requests: number };
  /** The command that shows that both are the same again. */
  readonly verify: string;
}

/** What a person can choose where the filters differ. */
export const CHOICES: readonly string[] = [
  "a permit that lets in the same people as TypeScript, with a statement that filters as TypeScript does",
  "leave the statement out and write this query by hand",
  "change on purpose who gets these rows, and write that down where the port keeps its changes",
];

const keyOf = ({ claim, value }: Condition) => `${claim ?? "?"} = ${value}`;

const lacking = (all: readonly Condition[], from: readonly Condition[]) => {
  const there = new Set(from.map(keyOf));

  return all.filter((one) => there.has(keyOf(one)) === false);
};

const people = (what: string, who: readonly string[]) =>
  who.length === 0 ? `who ${what} rows is not worked out` : `${who.join(", ")} ${what} rows`;

const SHOWN = {
  request: "a request lost a row by it",
  "made row": "a row that was made for it is lost, and no request lost one",
  nothing: "no row showed it, which does not prove that they are the same",
} as const;

const shownWords = ({ by, requests }: NonNullable<Filters["shown"]>) =>
  `${SHOWN[by]}, in ${requests} request${requests === 1 ? "" : "s"}`;

/**
 * Undefined when both filter alike. A condition without a claim is only alike when it is written alike. `who` are those that
 * would get their rows back by following TypeScript; that nobody knows them is said there, for null means nobody.
 */
export function questionOf(filters: Filters, claims: readonly Claim[]): Finding | undefined {
  const { typescript, demanded, file, line, column, inside, loses, gains, shown, verify } = filters;
  const [dropped, added] = [lacking(typescript, demanded), lacking(demanded, typescript)];

  if (dropped.length === 0 && added.length === 0) return undefined;

  const wordsOf = (all: readonly Condition[]) =>
    all.length === 0
      ? "nothing that could be named"
      : all
          .map(({ claim, value }) => {
            const known = claims.find(({ id }) => id === claim);

            return known === undefined ? value : `${known.words} (${value})`;
          })
          .join(" and ");

  // Only a condition that the prover adds takes rows away.
  const lost = loses.length === 0 ? "people that nobody has worked out" : loses.join(", ");

  return {
    kind: "ask",
    layer: "access",
    code: "filter-differs",
    about: inside,
    file,
    line,
    column,
    missing: null,
    does: `TypeScript filters on ${wordsOf(typescript)} (${file}:${line})`,
    why: `sql_proof demands ${wordsOf(demanded)}; ${people("loses", loses)}; ${people("gains", gains)}${shown === undefined ? "" : `; ${shownWords(shown)}`}`,
    change: `Choose one. ${CHOICES.map((one, at) => `${at + 1}: ${one}`).join(". ")}`,
    lookAt:
      "Rights stay as the source has them, unless a person decides otherwise. Only conditions on who asks are named here: the query can have more",
    who: added.length === 0 ? null : lost,
    verify,
    needs: ["filter-differs"],
  };
}
