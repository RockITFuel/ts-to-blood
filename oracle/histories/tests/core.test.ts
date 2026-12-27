import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { openBench } from "../core/bench.ts";
import { compareAt } from "../core/client.ts";
import { histories } from "../core/generate.ts";
import { filled, made, type History } from "../core/history.ts";
import { compareOn, momentsOf } from "../core/play.ts";
import { NOTES, notes, planOf, type NoteFault } from "./notes.ts";

async function search(fault: NoteFault | undefined, seed: number, togetherOneIn = 0) {
  const [reference, subject] = [notes("one"), notes("other", fault)];
  let played = 0;
  let law: string | undefined;

  const details = await fc.check(
    fc.asyncProperty(histories(planOf(togetherOneIn)), async (history) => {
      played += 1;
      const { parted } = await compareOn(NOTES, history, reference, subject);

      if (parted === null) return true;
      law ??= parted.law;

      return parted.law !== law;
    }),
    { seed, numRuns: 200 },
  );

  return { smallest: details.counterexample?.[0], runs: details.numRuns, played, law };
}

const operationsOf = (history: History | undefined) => history?.map((step) => step.operation);

describe("two servers that do the same", () => {
  test.each([1, 2, 3])("part nowhere, seed %i", async (seed) => {
    expect((await search(undefined, seed)).smallest).toBeUndefined();
  });
});

describe("a planted fault", () => {
  test.each([1, 2, 3, 4, 5])("is found and made as small as it can be, seed %i", async (seed) => {
    const closed = await search("changes-a-closed-note", seed);

    expect(operationsOf(closed.smallest)).toEqual(["write", "close", "change"]);
    expect(closed.law).toBe("change: 409 closed, and in the other 200");
    expect(closed.smallest?.every((step) => step.as === "owner")).toBe(true);
    // What it costs matters: each history is requests to two servers.
    expect(closed.played - closed.runs).toBeLessThan(70);

    const right = await search("anybody-closes", seed);

    expect(right.smallest?.map(({ operation, as }) => `${operation} ${as}`)).toEqual([
      "write owner",
      "close guest",
    ]);
  });

  test.each([1, 2, 3, 4, 5])("that only two at once can meet is found, seed %i", async (seed) => {
    const found = await search("takes-two-at-once", seed, 3);

    // Two that write one text, or one that writes what the other makes of a note that was there: each is as small as it gets.
    expect(["write write", "write write change", "write change write"]).toContain(
      operationsOf(found.smallest)?.join(" "),
    );
    expect(found.smallest?.at(-1)?.isTogether).toBe(true);
    // Two at once can end in more than one way, and each of them is right.
    expect((await search(undefined, seed, 3)).smallest).toBeUndefined();
  });
});

test("a value of an earlier step is that of this server, and a history without the step still runs", () => {
  const before = [
    { operation: "write", isDone: true, body: { id: "first" } },
    { operation: "write", isDone: false, body: { id: "refused" } },
    { operation: "write", isDone: true, body: { id: "last" } },
  ];

  expect(filled({ id: made("write", "/id") }, before)).toEqual({ id: "last" });
  expect(filled({ id: made("write", "/id", 1) }, before)).toEqual({ id: "first" });
  expect(filled({ id: made("write", "/id", 2) }, before)).toEqual({ id: "nothing-made" });
});

test("steps at the same moment stand together", () => {
  const step = { operation: "write", as: "owner", input: {} };

  expect(momentsOf([step, { ...step, isTogether: true }, step]).map((one) => one.length)).toEqual([
    2, 1,
  ]);
});

test("a known difference ends the history with its name, and one beside it is still found", async () => {
  const history: History = [
    { operation: "write", as: "owner", input: { text: "a" } },
    { operation: "close", as: "guest", input: { id: made("write", "/id") } },
    { operation: "change", as: "owner", input: { id: made("write", "/id"), text: "b" } },
  ];

  const app = {
    ...NOTES,
    known: [
      {
        name: "guests-may-close",
        fits: ({
          step,
          subject,
        }: {
          step: { operation: string };
          subject: { answer: { status: number } };
        }) => step.operation === "close" && subject.answer.status === 200,
      },
    ],
  };

  const faulty = notes("other", "anybody-closes");

  expect(await compareOn(app, history, notes("one"), faulty)).toMatchObject({
    known: "guests-may-close",
    judged: 2,
    parted: null,
  });
  expect((await compareOn(NOTES, history, notes("one"), faulty)).parted?.index).toBe(1);
});

test("the bench gives over HTTP what is found without it", async () => {
  const bench = await openBench(NOTES, notes("one"), notes("other", "changes-a-closed-note"));

  const history: History = [
    { operation: "write", as: "owner", input: { text: "a" } },
    { operation: "close", as: "owner", input: { id: made("write", "/id") } },
    { operation: "change", as: "owner", input: { id: made("write", "/id"), text: "b" } },
  ];

  try {
    expect((await compareAt(bench.address, history)).parted?.index).toBe(2);
    expect((await compareAt(bench.address, history.slice(0, 2))).parted).toBeNull();
    expect(bench.played()).toHaveLength(2);
  } finally {
    await bench.close();
  }
});
