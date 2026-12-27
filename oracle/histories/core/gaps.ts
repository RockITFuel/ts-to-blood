import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Finding, Report } from "../../../cli/check/format.ts";

/** What a mutation run says: which changes of the reference no history noticed, in the form of every other finding. */

export interface GapRun {
  readonly said: string;
  /** Null when the histories were not right before anything was changed: then a mutant says nothing. */
  readonly out: string | null;
}

interface Mutant {
  readonly source: string;
  readonly line: number;
  readonly original: string;
  readonly replacement: string;
  readonly function?: string;
  /** `killed`, `survived`, or why it was not judged. */
  readonly outcome: string;
  /** Why it survived: `branch-never-taken`. */
  readonly class?: string;
}

interface Results {
  /** The package judged with less than it should: an oracle failed before anything was changed. */
  readonly provisional: boolean;
  readonly mutantSeconds: number;
  /** Not there when the package refused to start, and then `cause` says why. */
  readonly results?: readonly Mutant[];
  readonly cause?: string;
}

/** The code did not run at all, so nothing is known of what the subject does there. */
const NOT_RUN = new Set(["unreached", "branch-never-taken", "uncovered"]);

/** The package could not tell: neither noticed nor missed. */
const NOT_JUDGED = new Set([
  "blocked",
  "crashed",
  "framework-error",
  "indeterminate",
  "setup-error",
  "timeout",
]);

/** `folder`: how the findings call the folder of the copy, so that they name the file that people know. */
export function gapsIn(
  run: GapRun,
  name: string,
  folder: string,
  verify: string,
  /** Whether a changed line is one that these histories are about. */
  isOwn: (source: string, line: number) => boolean = () => true,
): Report {
  const file = join(run.out ?? "", "results.json");

  if (run.out === null || existsSync(file) === false)
    return {
      asked: [],
      findings: [],
      unchecked: [
        `the histories were not right before anything was changed: ${run.said.slice(-3_000)}`,
      ],
    };

  const {
    provisional,
    mutantSeconds,
    results: all,
    cause,
  }: Results = JSON.parse(readFileSync(file, "utf8"));

  if (all === undefined)
    return { asked: [], findings: [], unchecked: [`no mutant was run: ${cause ?? "no results"}`] };

  const results = all.filter(({ source, line }) => isOwn(source, line));
  const open = results.filter(({ outcome }) => NOT_JUDGED.has(outcome));
  const killed = results.filter(({ outcome }) => outcome === "killed").length;

  const gaps = results.filter(
    ({ outcome }) => outcome !== "killed" && NOT_JUDGED.has(outcome) === false,
  );

  const findings = gaps.map((gap): Finding => {
    const reason = gap.class ?? gap.outcome;
    const isRun = NOT_RUN.has(reason) === false;

    return {
      kind: "warning",
      who: null,
      code: isRun ? "HISTORY_BLIND" : "HISTORY_NOT_REACHED",
      layer: "handler",
      about: `${name}: ${gap.function ?? basename(gap.source)}`,
      file: gap.source.includes("/src/")
        ? join("apps/api", gap.source.slice(gap.source.indexOf("/src/") + 1))
        : join(folder, basename(gap.source)),
      line: gap.line,
      column: 1,
      missing: isRun ? null : `a history that comes to \`${gap.original.trim().slice(0, 200)}\``,
      does: gap.original.trim().slice(0, 300),
      why: `with \`${gap.replacement.trim().slice(0, 200)}\` in its place every history stays the same (${reason}), so nobody would see it when Blood does that`,
      change: null,
      lookAt: null,
      verify,
      needs: [],
    };
  });

  return {
    asked: [
      {
        name: `${name}: mutants of TypeScript`,
        // Not reached is never clean, and a change that nobody sees is not either.
        isDone: gaps.length === 0,
        said: `${killed} of ${results.length} noticed, in ${Math.round(mutantSeconds)} s`,
      },
    ],
    findings,
    unchecked: [
      ...(provisional ? ["the histories were not right before anything was changed"] : []),
      ...open.map(
        ({ source, line, outcome }) => `${basename(source)}:${line} was not judged: ${outcome}`,
      ),
    ],
  };
}
