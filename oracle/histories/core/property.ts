import { pass, violation, type Observation, type Verdict as Said } from "@tanstack/oracles";
import type fc from "fast-check";
import type { History } from "./history.ts";
import type { Verdict } from "./play.ts";

/**
 * The parts of an `oracleProperty` that are the same for every app. The model of the package answers at once and cannot wait
 * for a server, so the driver plays the history on the reference and on the subject, and what is recorded is where the two
 * part. The model says that they part nowhere. Ids and moments of one run stay out of the trace of a history that is right:
 * the package plays some twice and wants the same trace.
 */

export interface Histories {
  readonly drawn: fc.Arbitrary<History>;
  readonly runs: number;
  /** Failures of before, as they were made small: they run first, for good. */
  readonly fixed: readonly { readonly name: string; readonly history: History }[];
}

/** What a history has to hold to be right: nothing of the two apps, only that they agree. */
interface Agreed {
  readonly parted: null;
}

const verdictsIn = (trace: readonly Observation[]): readonly Verdict[] =>
  trace.flatMap(({ checkpoint, value }) => {
    if (checkpoint !== "verdict") return [];
    const verdict: Verdict = JSON.parse(String(value));

    return [verdict];
  });

export const partsOf = (
  { drawn, runs, fixed }: Histories,
  verdictOf: (history: History) => Promise<Verdict>,
) => ({
  histories: { arbitrary: drawn, runs, fixedSeeds: [1], fixed },
  model: (): Agreed => ({ parted: null }),
  driver: async (history: History, observe: (checkpoint: string, value: string) => void) => {
    observe("verdict", JSON.stringify(await verdictOf(history)));
  },
  check: (_: History, trace: readonly Observation[]): Said => {
    const [verdict] = verdictsIn(trace);

    if (verdict === undefined) return violation("verdict", "nothing was played", "played");

    if (verdict.parted === null) return pass;

    const { index, law, differences, reference, subject } = verdict.parted;

    return violation(
      `step ${index + 1}`,
      differences
        .slice(0, 5)
        .map(({ said }) => said)
        .join("\n"),
      law,
      { actual: subject, expected: reference },
    );
  },
});
