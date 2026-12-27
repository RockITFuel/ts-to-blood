import type { Finding } from "../../../cli/check/format.ts";
import type { Played } from "./bench.ts";
import { canonical, type History, type Step } from "./history.ts";
import type { Verdict } from "./play.ts";

/** What a run says: the smallest history where the two part, and what no history ever reached. */

export interface Found {
  readonly verdict: Verdict;
  readonly history: History;
  /** The steps of the first history that failed, before it was made smaller. */
  readonly firstLength: number;
  readonly historiesUntilFound: number;
  readonly secondsUntilFound: number;
  readonly historiesToShrink: number;
  readonly secondsToShrink: number;
}

const seconds = (played: readonly Played[]) =>
  Math.round(played.reduce((sum, { milliseconds }) => sum + milliseconds, 0) / 100) / 10;

/** While it is made smaller, each history that still fails by the same law is smaller than the one before it. */
export function foundIn(played: readonly Played[]): Found | null {
  const at = played.findIndex(({ verdict }) => verdict.parted !== null);
  const first = played[at];

  if (first === undefined) return null;

  const law = first.verdict.parted?.law;
  const after = played.slice(at + 1);
  const last = after.findLast(({ verdict }) => verdict.parted?.law === law) ?? first;

  return {
    verdict: last.verdict,
    history: last.history,
    firstLength: first.history.length,
    historiesUntilFound: at + 1,
    secondsUntilFound: seconds(played.slice(0, at + 1)),
    historiesToShrink: after.length,
    secondsToShrink: seconds(after),
  };
}

const stepText = ({ operation, as, input, isTogether }: Step, index: number) =>
  `${index + 1}. ${isTogether === true ? "at the same moment, " : ""}${operation} as ${as} with ${JSON.stringify(input)}`;

const short = (text: string, most = 600) => (text.length > most ? `${text.slice(0, most)}…` : text);

export interface Place {
  readonly file: string;
  readonly line: number;
}

/** The difference in the one form that all layers have, with the steps that lead to it. */
export function findingOf(
  { verdict, history }: Pick<Found, "verdict" | "history">,
  about: (operation: string) => string,
  placeOf: (operation: string) => Place,
  verify: string,
): Finding {
  const { parted } = verdict;

  if (parted === null) throw new Error("the two do not part in this history");

  const operation = history[parted.index]?.operation ?? "";
  const places = [...new Set(parted.differences.map(({ place }) => place))];

  return {
    kind: "error",
    who: null,
    code: "HISTORY_DIFFERS",
    layer: "handler",
    about: about(operation),
    ...placeOf(operation),
    column: 1,
    missing: null,
    does: short(canonical(parted.reference)),
    blood: short(canonical(parted.subject)),
    why: [
      `the two part at step ${parted.index + 1} of ${history.length} (${parted.law}):`,
      ...history.map(stepText),
      ...parted.differences.slice(0, 5).map(({ said }) => `- ${short(said, 300)}`),
    ].join("\n            "),
    change: null,
    lookAt: `what differs: ${short(places.join(", "), 300)}`,
    verify,
    needs: [],
  };
}

export interface Reached {
  readonly histories: number;
  readonly steps: number;
  /** Steps after a known difference, or after a difference: they were played and held against nothing. */
  readonly notJudged: number;
  readonly outcomes: Readonly<Record<string, number>>;
  readonly known: Readonly<Record<string, number>>;
  /** How often each person asked each operation. */
  readonly asked: Readonly<Record<string, number>>;
}

const countOf = (names: readonly string[]): Readonly<Record<string, number>> =>
  Object.fromEntries(
    [...Map.groupBy(names, (name) => name)]
      .map(([name, all]) => [name, all.length] as const)
      .toSorted(([one], [other]) => (one < other ? -1 : 1)),
  );

export const reachedIn = (played: readonly Played[]): Reached => ({
  histories: played.length,
  steps: played.reduce((sum, { verdict }) => sum + verdict.judged, 0),
  notJudged: played.reduce((sum, { verdict }) => sum + verdict.steps - verdict.judged, 0),
  outcomes: countOf(played.flatMap(({ verdict }) => verdict.outcomes)),
  known: countOf(played.flatMap(({ verdict }) => verdict.known ?? [])),
  asked: countOf(
    played.flatMap(({ history, verdict }) =>
      history.slice(0, verdict.judged).map(({ operation, as }) => `${operation} as ${as}`),
    ),
  ),
});

/** What the reference can answer and no history made it answer: nothing is known of the subject there. */
export const notReached = ({ outcomes }: Reached, expected: readonly string[]): readonly string[] =>
  expected.filter((one) => outcomes[one] === undefined);

/** An answer that nobody wrote down, such as a 500: right on both sides, and still worth a look. */
export const notExpected = ({ outcomes }: Reached, expected: readonly string[]) =>
  Object.keys(outcomes).filter((one) => expected.includes(one) === false);
