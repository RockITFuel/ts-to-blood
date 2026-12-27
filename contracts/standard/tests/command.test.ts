import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The command on a small app that cannot start here: no settings, and a package that is not installed. */

const APP = join(import.meta.dir, "app");

const CLI = join(import.meta.dir, "../../../cli.ts");

const CONFIG = join(APP, "source.json");

async function run(target: string) {
  const started = Bun.spawn(
    [process.execPath, CLI, "schema", target, "--source-file", CONFIG],
    { cwd: APP, stdout: "pipe", stderr: "pipe" },
  );

  const [code, blood, said] = await Promise.all([
    started.exited,
    new Response(started.stdout).text(),
    new Response(started.stderr).text(),
  ]);

  return { code, blood, said };
}

const NAMES = ["list", "kinds", "untagged", "shown", "given", "exact", "save"].map(
  (one) => `tags.${one}`,
);

const TARGETS = [
  ...[...NAMES, "Title", "nothing"].map((name) => `src/tags.ts:${name}`),
  "src/limited.ts:Few",
];

const answers = new Map<string, Awaited<ReturnType<typeof run>>>();

/** Three beside each other: each asks a checker of its own, and the machine is shared. */
async function askNext(waiting: string[]): Promise<void> {
  const target = waiting.pop();

  if (target === undefined) return;
  answers.set(target, await run(target));
  await askNext(waiting);
}

beforeAll(async () => {
  const waiting = [...TARGETS];

  await Promise.all([askNext(waiting), askNext(waiting), askNext(waiting)]);
}, 120_000);

function ask(target: string) {
  const found = answers.get(target);

  if (found === undefined) throw new Error(`${target} was not asked`);

  return found;
}

describe("schema on another repository", () => {
  test("a procedure: its input, and its output from what it returns", () => {
    const { code, blood, said } = ask("src/tags.ts:tags.list");

    expect(said).toContain("done  tags.list (input): TagsListInput");
    expect(said).toContain("done  tags.list (output): TagsListOutput");
    expect(blood).toContain("pub struct TagsListInput");
    expect(blood).toContain("priv fn max_chars(");
    expect(blood).toContain("made: wire.Instant");
    expect(code).toBe(0);
  });

  test("the places that need a mark are told as data", () => {
    const { code, said } = ask("src/tags.ts:tags.list");
    expect(said).toContain("mark  tags.list (output): items[].made is a date");
    expect(code).toBe(0);

    const { said: kinds, code: asked } = ask("src/tags.ts:tags.kinds");
    expect(kinds).toContain("mark  tags.kinds (output): ids is a set");
    expect(kinds).toContain("ASK transport (types)");
    expect(kinds).toContain("write a mark `bigint` at count");
    expect(asked).toBe(1);

    expect(ask("src/tags.ts:tags.untagged").said).toContain("a union without a tag");
  });

  test("a value that is wider than its type is a warning where it is given", () => {
    const { code, said } = ask("src/tags.ts:tags.shown");
    expect(said).toContain("WARNING wider-than-its-type (types)  src/tags.ts:");
    expect(said).toContain("sends also: [].secret, [].by");
    expect(said).toContain("sends also: secret, by");
    expect(said).toContain("0 errors, 0 asks, 2 warnings");
    expect(code).toBe(0);
    expect(ask("src/tags.ts:tags.given").said).toContain("sends also: secret, by");
    expect(ask("src/tags.ts:tags.exact").said).toContain("0 warnings");
  });

  test("a schema that is exported itself", () => {
    const { code, said } = ask("src/tags.ts:Title");

    expect(said).toContain("done  Title: ");
    expect(code).toBe(0);
  });

  test("what is lost is an error at its line, for the input and the output", () => {
    const { code, said } = ask("src/tags.ts:tags.save");

    expect(said).toContain("ERROR check-by-function (types)  src/tags.ts:");
    expect(said).toContain('title !== "none"');
    expect(said).toContain("ERROR any (types)  src/tags.ts:");
    expect(code).toBe(1);
  });

  test("a bound from a package that was not loaded is no bound: it says which package", () => {
    const { code, said } = ask("src/limited.ts:Few");

    expect(said).toContain("a-server");
    expect(said).toContain("--load");
    // Nothing is wrong with the schema: it could not be looked at.
    expect(code).toBe(2);
  });

  test("a name that is not there gives the names that are", () => {
    const { code, said } = ask("src/tags.ts:nothing");

    expect(said).toContain("tags.list");
    expect(code).toBe(1);
  });
});

test("generated types are standalone wire types and report date fields", () => {
  for (const { blood } of answers.values()) expect(blood).not.toContain("app_internal.");
  expect(ask("src/tags.ts:tags.list").said).toContain("dates  tags.list (output): items[].made");
});

test("--out puts the types alone in a file of their own", async () => {
  const folder = mkdtempSync(join(tmpdir(), "schema-out-"));

  try {
    const file = join(folder, "tags.blood");

    const started = Bun.spawn(
      [
        process.execPath,
        CLI,
        "schema",
        "src/tags.ts:tags.list",
        "--source-file",
        CONFIG,
        "--out",
        file,
      ],
      { cwd: APP, stdout: "pipe", stderr: "pipe" },
    );

    const [code, printed] = await Promise.all([
      started.exited,
      new Response(started.stdout).text(),
    ]);

    expect(code).toBe(0);
    expect(printed).toBe("");

    const written = readFileSync(file, "utf8");

    expect(written).toContain("pub struct TagsListOutput");
    expect(written).not.toContain("done  ");
  } finally {
    rmSync(folder, { recursive: true });
  }
}, 120_000);
