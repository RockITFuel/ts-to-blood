import { expect, test } from "bun:test";
import ts from "typescript";
import { GuardReader, type EntryRead, type EntryShape } from "../reader.ts";
import { CLUB } from "./roles.ts";

/** Made-up procedures of the club, read with the checker of TypeScript. */

const GUARDS = `
export interface Caller { id: string; role: string }
export function signedIn(context: { caller: Caller | null }): Caller {
  if (context.caller === null) throw new Error("no");
  return context.caller;
}
export const withRole = (role: string) => (context: { caller: Caller }) => {
  if (context.caller.role !== role) throw new Error("no");
};
export function ownOnly(caller: Caller, id: string) { if (caller.id !== id) throw new Error("no") }
export const hasRole = (caller: Caller, role: string) => caller.role === role;
export const verdict = (caller: Caller, asked: { role: string }) => ({ ok: caller.role === asked.role });
`;

const ROUTER = `
export interface Input { playerId: string; role: string; isAway: boolean; ids: string[] }
export interface Given { input: Input; context: { caller: any } }
interface Chain { use(step: unknown): Chain; handler(run: unknown): unknown }
export declare const procedure: Chain;
export declare const store: { save(x: unknown): void; ids: string[] };
export declare function fail(x: string): never;
export declare function tryPromise(run: () => unknown): unknown;
export declare function later(run: () => unknown): unknown;
`;

const SHAPE: EntryShape = {
  middleware: ["use"],
  handler: ["handler"],
  fails: ["fail"],
  runs: ["tryPromise"],
  negates: ["not"],
};

const IMPORTS = `
import { signedIn, withRole, ownOnly, hasRole, verdict, type Caller } from "./guards";
import { procedure, store, fail, tryPromise, later, type Given } from "./router";
const not = (x: boolean) => !x;
`;

/** The last procedure of the code. */
function readOf(code: string): EntryRead {
  const files = new Map([
    ["/club/src/guards.ts", GUARDS],
    ["/club/src/router.ts", ROUTER],
    ["/club/src/teams.ts", `${IMPORTS}${code}`],
  ]);

  const options: ts.CompilerOptions = {
    strict: true,
    noLib: true,
    types: [],
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  };

  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options, true),
    fileExists: (path) => files.has(path),
    directoryExists: () => true,
    getDirectories: () => [],
    readFile: (path) => files.get(path),
    getSourceFile: (path, target) => {
      const text = files.get(path);

      return text === undefined ? undefined : ts.createSourceFile(path, text, target, true);
    },
  };

  const program = ts.createProgram([...files.keys()], options, host);

  const reader = new GuardReader(program.getTypeChecker(), CLUB.guards, SHAPE, (file) =>
    file.fileName.replace("/club/", ""),
  );

  const file = program.getSourceFile("/club/src/teams.ts");
  const entry = file === undefined ? undefined : reader.entriesIn(file).at(-1);

  if (entry === undefined) throw new Error("There is no procedure");

  return reader.read(entry);
}

const rightsOf = ({ rights }: EntryRead) =>
  rights.map(({ any }) =>
    any
      .map(
        ({ action, on, denied }) =>
          `${denied === true ? "not " : ""}${action ?? `own ${on["id"]}`}`,
      )
      .join(" or "),
  );

const kindsOf = ({ told }: EntryRead) => told.map(({ kind }) => kind);

const handler = (body: string) => `procedure.handler(({ input, context }: Given) => {
  const caller = signedIn(context);
  ${body}
});`;

/** Exactly these rights, and nothing that a person has to look at. */
function expectRights(code: string, ...rights: readonly string[]): void {
  const read = readOf(code);
  expect(read.told).toEqual([]);
  expect(rightsOf(read)).toEqual([...rights]);
}

test("a middleware that a constant holds is followed", () => {
  const read = readOf(`
const open = withRole("coach");
export const list = procedure.use(open).handler(() => []);
`);

  expect(read.rights.flatMap(({ any }) => any).map(({ action }) => action)).toEqual(["role:coach"]);
});

test("a guard in the middleware, also of a chain that begins in another constant", () => {
  expectRights('procedure.use(withRole("coach")).handler(() => 1);', "role:coach");

  expectRights(
    'const coaches = procedure.use(withRole("coach"));\ncoaches.use(withRole("board")).handler(() => 1);',
    "role:coach",
    "role:board",
  );

  expectRights(
    'procedure.use(({ context }: Given) => { if (not(hasRole(context.caller, "coach"))) throw new Error(); }).handler(() => 1);',
    "role:coach",
  );
});

test("a guard that throws, with its arguments through helpers, constants and objects", () => {
  expectRights(handler("ownOnly(caller, input.playerId);"), "own input.playerId");

  expectRights(
    `const allow = (given: { playerId: string }, who: Caller) => { ownOnly(who, given.playerId); return who };
     ${handler("const { playerId } = input; allow({ playerId }, caller);")}`,
    "own input.playerId",
  );

  expectRights(handler("tryPromise(() => ownOnly(caller, input.playerId));"), "own input.playerId");
});

test("a check that gives yes or no, in each way that code refuses on it", () => {
  const refused = [
    'if (!hasRole(caller, "coach")) throw new Error();',
    'const may = hasRole(caller, "coach"); if (may === false) throw new Error();',
    'if (hasRole(caller, "coach")) return 1; throw new Error();',
    'if (hasRole(caller, "coach")) { store.save(1); } else { return fail("no"); }',
    'return hasRole(caller, "coach") ? 1 : fail("no");',
    'if (not(verdict(caller, { role: "coach" }).ok)) throw new Error();',
    'const { id } = caller; if (id === "" || !verdict(caller, { role: "coach" }).ok) throw new Error();',
  ];

  for (const body of refused)
    expect({ body, rights: rightsOf(readOf(handler(body))) }).toEqual({
      body,
      rights: ["role:coach"],
    });

  expectRights(
    `const isCoach = (who: Caller) => hasRole(who, "coach");\n${handler("if (!isCoach(caller)) throw new Error();")}`,
    "role:coach",
  );
});

test("and, or and not keep their meaning", () => {
  const [coach, board] = ['hasRole(caller, "coach")', 'hasRole(caller, "board")'];

  expectRights(
    handler(`if (!${coach} && !${board}) throw new Error();`),
    "role:coach or role:board",
  );
  expectRights(
    handler(`if (!(${coach} || ${board})) throw new Error();`),
    "role:coach or role:board",
  );
  expectRights(
    handler(`if (!${coach} || !${board}) throw new Error();`),
    "role:coach",
    "role:board",
  );
  expectRights(handler(`if (${coach}) throw new Error();`), "not role:coach");
});

/** Whatever is not asked on every way in is told, and never counted as a right. */
const CONDITIONAL = [
  "if (input.isAway) ownOnly(caller, input.playerId);",
  "if (input.isAway) return 1; ownOnly(caller, input.playerId);",
  "for (const id of input.ids) ownOnly(caller, id);",
  "input.isAway && ownOnly(caller, input.playerId);",
  "try { ownOnly(caller, input.playerId); } catch { store.save(1); }",
  "later(() => ownOnly(caller, input.playerId));",
  'if (!input.isAway && !hasRole(caller, "coach")) throw new Error();',
  'switch (input.role) { case "x": ownOnly(caller, input.playerId); }',
];

test("a right on a condition is told with the condition, and is none that is always asked", () => {
  for (const body of CONDITIONAL) {
    const read = readOf(handler(body));
    expect({ body, rights: rightsOf(read) }).toEqual({ body, rights: [] });
    expect(kindsOf(read)).toContain("on a condition");
  }

  expect(readOf(handler(CONDITIONAL[1] ?? "")).told[0]?.words).toContain("input.isAway");
});

test("a catch that throws again takes nothing away", () => {
  expectRights(
    handler("try { ownOnly(caller, input.playerId); } catch (error) { throw error; }"),
    "own input.playerId",
  );
});

test("what cannot be followed is told: a role that is chosen, an answer that goes on, code without a body", () => {
  const chosen = readOf(handler("if (!hasRole(caller, input.role)) throw new Error();"));
  expect(rightsOf(chosen)).toEqual([]);
  expect(kindsOf(chosen)).toEqual(["guard not read", "refuses by who asks"]);

  const goesOn = readOf(handler('return { canEdit: hasRole(caller, "coach") };'));
  expect(rightsOf(goesOn)).toEqual([]);
  expect(goesOn.told[0]).toMatchObject({ kind: "answer not followed", at: "src/teams.ts:7" });

  const lost = readOf(
    `interface Policy { check(who: Caller): void }\ndeclare const policy: Policy;\n${handler("policy.check(caller);")}`,
  );

  expect(kindsOf(lost)).toEqual(["call not followed"]);
  expect(kindsOf(readOf("declare const run: any;\nprocedure.handler(run);"))).toEqual([
    "no handler",
  ]);
});

test("a guard's name elsewhere is no guard, and one without its code is told", () => {
  expectRights(
    `const other = { ownOnly: (who: Caller, id: string) => who.id === id };\n${handler("other.ownOnly(caller, input.playerId);")}`,
  );

  expect(kindsOf(readOf(handler("(context as any).ownOnly(caller, input.playerId);")))).toEqual([
    "guard not read",
  ]);
});

test("a function that calls itself ends", () => {
  expectRights(
    `function deep(who: Caller, id: string): void { ownOnly(who, id); deep(who, id); }\n${handler("deep(caller, input.playerId);")}`,
    "own input.playerId",
  );
});

test("a helper that can also go back without refusing does not end the way", () => {
  const read = readOf(
    `function coachOnly(who: Caller) { if (hasRole(who, "coach")) return; throw new Error(); }
     ${handler("if (input.isAway) { coachOnly(caller); return 1; } ownOnly(caller, input.playerId);")}`,
  );

  expect(rightsOf(read)).toEqual([]);
  expect(read.told.map(({ right }) => right?.ask)).toEqual(["role", "own"]);
});

test("a function in an object that a library runs, and one that is never seen to run", () => {
  expectRights(
    `const attempt = (run: () => unknown) => tryPromise({ try: run } as any);
     ${handler("attempt(() => ownOnly(caller, input.playerId));")}`,
    "own input.playerId",
  );

  const lost = readOf(
    `const keep = (run: () => unknown) => ({ run });\n${handler("return keep(() => ownOnly(caller, input.playerId));")}`,
  );

  expect(rightsOf(lost)).toEqual([]);
  expect(kindsOf(lost)).toEqual(["call not followed"]);
});

test("a refusal by who somebody is, without a guard, is told", () => {
  const read = readOf(handler("if (caller.id !== input.playerId) throw new Error();"));
  expect(rightsOf(read)).toEqual([]);
  expect(kindsOf(read)).toEqual(["refuses by who asks"]);
  // About the input alone it is no matter of who asks.
  expectRights(handler('if (input.playerId === "") throw new Error();'));
});
