import { expect, test } from "bun:test";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { answer, STATUS } from "../../cli/check/format.ts";
import { questionOf, type Filters } from "../filters.ts";
import { chosenPermit } from "../model.ts";
import { CLUB } from "./roles.ts";

/** The general permit model serves an app with roles and nothing else, without app-specific coupling. */

test("nothing in the general permit model names app-specific concepts", () => {
  const home = join(import.meta.dirname, "..");
  const files = globSync("{*,reader/*}.ts", { cwd: home });

  expect(files.length).toBeGreaterThanOrEqual(2);

  for (const file of files)
    expect(readFileSync(join(home, file), "utf8")).not.toMatch(
      /tenant|customer|portal|requirePermission/iu,
    );
});

const role = (name: string) => ({ ask: "role", action: `role:${name}`, on: {} });

test("the permit of a role leaves open what it does not ask", () => {
  const own = { ask: "own", on: { id: "input.playerId" } };
  const { kind, fit } = chosenPermit(CLUB, { asked: [[role("coach")], [own]] });

  expect(kind.carries).toEqual(["role"]);
  expect(fit.action).toBe("role:coach");
  expect(fit.uncovered).toEqual(["own id = input.playerId"]);
  expect(CLUB.blood.permit(kind.blood, "Coach")).toBe("club.RolePermit<Coach>");
});

test("one of two roles is no permit for the first of them", () => {
  const { kind, fit } = chosenPermit(CLUB, { asked: [[role("coach"), role("board")]] });

  expect(kind.id).toBe("signed in");
  expect(fit.action).toBeUndefined();
  expect(fit.uncovered).toEqual(["role role:coach, or role role:board"]);
});

const FILTERS: Filters = {
  typescript: [{ claim: "role", value: "caller.role" }],
  demanded: [{ claim: "own id", value: "caller.id" }],
  file: "src/teams.ts",
  line: 12,
  column: 3,
  inside: "listPlayers",
  loses: ["a coach with no own row"],
  gains: [],
  verify: "bun cli.ts proc teams.listPlayers",
};

test("another filter is a question with who loses and the choices, never a narrower one in silence", () => {
  const asked = questionOf(FILTERS, CLUB.claims);

  expect(asked).toMatchObject({ layer: "access", kind: "ask", file: "src/teams.ts", line: 12 });
  expect(asked?.does).toBe(
    "TypeScript filters on the role of the caller (caller.role) (src/teams.ts:12)",
  );
  expect(asked?.why).toBe(
    "sql_proof demands the caller's own id (caller.id); a coach with no own row loses rows; who gains rows is not worked out",
  );
  expect(asked?.who).toBe("a coach with no own row");
  expect(asked?.change).toContain("3: change on purpose");

  // Null would say that nobody loses anything.
  expect(questionOf({ ...FILTERS, loses: [] }, CLUB.claims)?.who).toContain(
    "nobody has worked out",
  );

  if (asked === undefined) throw new Error("There is no question");
  const report = { asked: [{ name: "listPlayers", isDone: true, said: "" }], findings: [asked] };
  expect(answer({ ...report, unchecked: [] }).status).toBe(STATUS.found);
});

test("the same filter is no question, and one filter more or less always is", () => {
  const { typescript, demanded } = FILTERS;

  expect(questionOf({ ...FILTERS, demanded: typescript }, CLUB.claims)).toBeUndefined();
  expect(
    questionOf({ ...FILTERS, demanded: [...typescript, ...demanded] }, CLUB.claims),
  ).toBeDefined();
  expect(questionOf({ ...FILTERS, demanded: [] }, CLUB.claims)?.why).toContain(
    "demands nothing that could be named",
  );
  // A condition that the app has no name for is not taken for another one.
  const unnamed = { claim: null, value: "team.closed = false" };
  expect(
    questionOf({ ...FILTERS, typescript: [unnamed], demanded: typescript }, CLUB.claims)?.does,
  ).toContain("team.closed = false");
});

const whyWith = (by: "request" | "made row" | "nothing", requests: number) =>
  questionOf({ ...FILTERS, shown: { by, requests } }, CLUB.claims)?.why;

test("it says what showed the lost row, and that no row proves nothing", () => {
  expect(whyWith("request", 1)).toEndWith("a request lost a row by it, in 1 request");
  expect(whyWith("made row", 7)).toContain("no request lost one, in 7 requests");
  expect(whyWith("nothing", 104)).toContain(
    "does not prove that they are the same, in 104 requests",
  );
});
