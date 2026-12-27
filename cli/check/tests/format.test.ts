import { describe, expect, test } from "bun:test";
import { answer, type Asked, type Finding, type Report } from "../format.ts";

const ERROR: Finding = {
  kind: "error",
  code: "record-lock",
  layer: "sql",
  about: "quotes.send",
  file: "apps/api/src/quotes/send.service.ts",
  line: 40,
  column: 7,
  missing: "column quote.sent_at",
  does: "locks the row, then writes the moment",
  why: "the prover has no lock on a record that is found by its number",
  change: '.for("update")',
  lookAt: "the order of the two writes",
  verify: "cli.ts proc quotes.send --verify",
  who: null,
  needs: ["record-lock", "bound"],
};

const WARNING: Finding = {
  ...ERROR,
  kind: "warning",
  code: "never-true",
  about: "quotes.list",
  missing: null,
  does: null,
  change: null,
  needs: [],
};

const ASK: Finding = {
  ...ERROR,
  kind: "ask",
  code: "wider-read",
  layer: "access",
  who: "a member of another project",
};

const DONE: Asked = { name: "quotes.send", isDone: true, said: "400 questions, 0 different" };

const report = (findings: readonly Finding[], more: Partial<Report> = {}): Report => ({
  asked: [DONE],
  findings,
  unchecked: [],
  ...more,
});

const lastLine = (text: string) => text.split("\n").at(-1);

describe("the exit status", () => {
  test("0 without findings, 1 for an error or a question", () => {
    expect(answer(report([])).status).toBe(0);
    expect(answer(report([ERROR])).status).toBe(1);
    expect(answer(report([ASK])).status).toBe(1);
  });

  test("a warning only counts when that is asked for, and is always told", () => {
    expect(answer(report([WARNING])).status).toBe(0);
    expect(answer(report([WARNING]), { isStrict: true }).status).toBe(4);
    expect(lastLine(answer(report([WARNING])).text)).toBe("0 errors, 0 asks, 1 warning");
  });

  test("what was asked decides, however well its helpers went", () => {
    const helper: Asked = { name: "helper", isDone: true, said: "400 questions, 0 different" };
    const main: Asked = { name: "main", isDone: false, said: "refused" };
    const { text, status } = answer(report([], { asked: [main, helper] }));

    expect(status).toBe(1);
    expect(text.split("\n")[0]).toBe("NOT DONE  main: refused");
  });

  test("work to do wins over what was not checked, which is still counted", () => {
    const unchecked = ["a.ts is not there"];

    for (const one of [ERROR, ASK]) {
      const { text, status } = answer(report([one], { unchecked }));

      expect(status).toBe(1);
      expect(text.startsWith("NOT CHECKED: a.ts is not there")).toBe(true);
      expect(lastLine(text)).toEndWith("0 warnings, 1 not checked");
    }
  });

  test("2 when nothing was found and something was not checked, or nothing was asked", () => {
    const unchecked = ["a.ts is not there"];

    expect(answer(report([], { unchecked })).status).toBe(2);
    expect(answer(report([WARNING], { unchecked }), { isStrict: true }).status).toBe(2);
    expect(answer(report([], { asked: [{ ...DONE, isDone: false }], unchecked })).status).toBe(2);
    expect(answer(report([], { asked: [] })).status).toBe(2);
  });
});

describe("the text", () => {
  test("has every field that says something, and none that does not", () => {
    const { text } = answer(report([ERROR]));

    expect(text).toContain("ERROR record-lock (sql)  apps/api/src/quotes/send.service.ts:40:7");
    expect(text).toContain("missing column quote.sent_at");
    expect(text).toContain("needs   together with bound");
    expect(text).toContain("verify  cli.ts proc quotes.send --verify");
    expect(text).not.toContain("who ");
    expect(answer(report([WARNING])).text).not.toContain("does ");
  });

  test("a change that opens access says who, and that it needs a review", () => {
    expect(answer(report([ASK])).text).toContain(
      "a member of another project would see or do more: needs a review",
    );
  });

  test("what stops somebody stands before what warns", () => {
    const { text } = answer(report([WARNING, ASK, ERROR]));

    expect(text.indexOf("ERROR")).toBeLessThan(text.indexOf("ASK "));
    expect(text.indexOf("ASK ")).toBeLessThan(text.indexOf("WARNING"));
  });
});

test("JSON has the same data, with a version and the status", () => {
  const given = report([ERROR, WARNING]);
  const { text, status } = answer(given, { isJson: true });

  expect(JSON.parse(text)).toEqual({ version: 1, status, ...given });
});

test("what belongs together is counted on top, with what else is done by it", () => {
  const { text } = answer(
    report([
      { ...ERROR, frees: ["quotes.resend"] },
      { ...ERROR, code: "bound" },
    ]),
  );

  expect(text).toContain("quotes.send: 2 changes needed together; done with it: quotes.resend");
});

test("fewer can be shown, and all are counted", () => {
  const { text } = answer(report([ERROR, { ...ERROR, about: "quotes.list" }], { notes: ["1 s"] }), {
    top: 1,
  });

  expect(text).toContain("1 more: --top 2, or --json.");
  expect(text.endsWith("1 s\n2 errors, 0 asks, 0 warnings")).toBe(true);
});

test("what Blood does stands right under what TypeScript does", () => {
  const { text } = answer(report([{ ...ERROR, does: "where id = $1", blood: "where id = $2" }]));

  expect(text).toContain("    does    where id = $1\n    blood   where id = $2\n");
});
