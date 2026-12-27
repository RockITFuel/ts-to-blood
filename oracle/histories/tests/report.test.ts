import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { answer } from "../../../cli/check/format.ts";
import type { Played } from "../core/bench.ts";
import { gapsIn } from "../core/gaps.ts";
import type { History } from "../core/history.ts";
import { findingOf, foundIn, notReached, reachedIn } from "../core/report.ts";

const write: History[number] = { operation: "write", as: "owner", input: { text: "a" } };

const played = (history: History, law: string | null, index = 0): Played => ({
  history,
  milliseconds: 100,
  verdict: {
    steps: history.length,
    judged: index + 1,
    outcomes: history.slice(0, index + 1).map(({ operation }) => `${operation}: 200`),
    known: null,
    parted:
      law === null
        ? null
        : {
            index,
            law,
            reference: { status: 409, body: null },
            subject: { status: 200, body: null },
            differences: [{ place: "the status", said: "the status: 409 and 200" }],
          },
  },
});

const FAILING = [
  played([write], null),
  played([write, write, write], "one", 1),
  // Another fault, which a smaller history came upon.
  played([write], "other"),
  played([write, write], "one", 1),
  played([write], null),
];

test("the smallest history is the last that failed by the law of the first", () => {
  expect(foundIn(FAILING)).toMatchObject({
    history: [write, write],
    firstLength: 3,
    historiesUntilFound: 2,
    historiesToShrink: 3,
  });
  expect(foundIn([played([write], null)])).toBeNull();
});

test("the finding has every step, both answers and the command that runs it again", () => {
  const found = foundIn(FAILING);

  if (found === null) throw new Error("nothing was found");

  const finding = findingOf(
    found,
    (operation) => `notes.${operation}`,
    () => ({ file: "notes.ts", line: 7 }),
    "bun run.ts notes --replay found.json",
  );

  const { text, status } = answer({ asked: [], findings: [finding], unchecked: [] });

  expect(text).toContain("ERROR HISTORY_DIFFERS (handler)  notes.ts:7:1");
  expect(text).toContain("2. write as owner with");
  expect(text).toContain("bun run.ts notes --replay found.json");
  expect(finding.does).toContain("409");
  expect(finding.blood).toContain("200");
  // A difference is work to do, and that wins over nothing having been asked.
  expect(status).toBe(1);
});

test("an answer that no history got is told", () => {
  expect(notReached(reachedIn(FAILING), ["write: 200", "write: 409 taken"])).toEqual([
    "write: 409 taken",
  ]);
});

test("a mutant that is not noticed, not reached or not judged keeps the run from passing", () => {
  const out = join(import.meta.dirname, "../.cache/tests/gaps");
  const mutant = { source: "src/notes.ts", line: 3, original: "a", replacement: "b" };

  const statusOf = (results: readonly object[]) => {
    mkdirSync(out, { recursive: true });
    writeFileSync(
      join(out, "results.json"),
      JSON.stringify({ provisional: false, mutantSeconds: 2, results }),
    );

    const report = gapsIn({ said: "", out }, "notes", "src", "again");

    return { report, status: answer(report).status };
  };

  const killed = { ...mutant, outcome: "killed" };

  expect(statusOf([killed]).status).toBe(0);
  expect(statusOf([killed, { ...mutant, outcome: "timeout" }]).status).toBe(2);

  const { report, status } = statusOf([
    killed,
    { ...mutant, outcome: "survived", class: "branch-never-taken" },
    { ...mutant, outcome: "survived", class: "output" },
  ]);

  expect(status).toBe(1);
  expect(report.findings.map(({ code }) => code)).toEqual(["HISTORY_NOT_REACHED", "HISTORY_BLIND"]);
});
