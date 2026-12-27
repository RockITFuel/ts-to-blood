import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Schema } from "effect";
import { answer, type Report } from "../../cli/check/format.ts";
import { readSourceConfig } from "../../source-config.ts";
import { asksOf, findingsOf, warningsOf } from "./findings.ts";
import { ANSWER, Answer, Asked, type Read } from "./load-form.ts";

/**
 * `cli.ts schema <file>[:<name>] --source-file <source.json>`: reads Standard JSON Schema inputs
 * and inferred TypeScript outputs, and emits Blood wire types plus findings for checks lost in JSON Schema.
 */

const HERE = import.meta.dir;

/** More files that cannot run than this, and the app is loaded by hand in another way. */
const MOST_LEFT_OUT = 40;

const NODE = Bun.which("node") ?? "node";

/** Without what the shell of who asks holds: an app must find no database and no key here. */
const env = { PATH: dirname(NODE), HOME: tmpdir(), TZ: "UTC" };

async function run(command: readonly string[]): Promise<string> {
  const started = Bun.spawn([...command], { cwd: HERE, env, stdout: "pipe", stderr: "pipe" });

  const [code, stdout, stderr] = await Promise.all([
    started.exited,
    new Response(started.stdout).text(),
    new Response(started.stderr).text(),
  ]);

  if (code !== 0) throw new Error(`${command.slice(0, 2).join(" ")}: ${stderr.slice(-2000)}`);

  return stdout;
}

type Loaded = (typeof Answer)["Type"] & { readonly leftOut: readonly string[] };

/** Tries again without a file of the app that could not run, until it loads or the file itself fails. */
async function load(asked: (typeof Asked)["Type"], firstMessage?: string): Promise<Loaded> {
  const stdout = await run([
    process.execPath,
    join(HERE, "load-command.ts"),
    Schema.encodeSync(Asked)(asked),
  ]);

  const line = stdout.split("\n").findLast((one) => one.startsWith(ANSWER));

  if (line === undefined) throw new Error(`No answer: ${stdout.slice(-2000)}`);
  const found = Schema.decodeUnknownSync(Answer)(line.slice(ANSWER.length));
  const { leftOut } = asked;

  if (found.kind === "read") return { ...found, leftOut };
  const isLast = found.file === null || found.file === join(asked.root, asked.file);

  if (isLast || leftOut.length >= MOST_LEFT_OUT)
    return { ...found, message: firstMessage ?? found.message, leftOut };

  return load({ ...asked, leftOut: [...leftOut, found.file ?? ""] }, firstMessage ?? found.message);
}

const titleOf = ({ name, part }: Read) => (part === "schema" ? name : `${name} (${part})`);

function saidOf({ type, problems }: Read): string {
  if (problems.length > 0) return `${problems.length} to write by hand`;

  return type === undefined ? "returns nothing" : type;
}

export async function schema(given: readonly string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...given],
    options: {
      "source-file": { type: "string" },
      source: { type: "string" },
      load: { type: "string", multiple: true, default: [] },
      json: { type: "boolean", default: false },
      /** The types alone, in a file of their own; the report stays on the screen. */
      out: { type: "string" },
    },
    allowPositionals: true,
  });

  const [target = ""] = positionals;
  const [file = "", name = ""] = target.split(":");

  if (file === "" || values["source-file"] === undefined) {
    console.error("Give a file, or a file and a name: `schema src/tags.ts:tags.list`.");

    return 1;
  }

  const config = resolve(values["source-file"]);
  const { repository } = readSourceConfig(config);
  const root = resolve(values.source ?? resolve(config, "..", repository));
  const folder = mkdtempSync(join(tmpdir(), "schemas-"));

  try {
    const returned = join(folder, "returned.json");
    const script = join(HERE, "returned-types.ts");
    await run([NODE, script, "--source", root, "--only", file, "--to", returned]);
    const packages = ["zod", ...values.load];
    const loaded = await load({ root, file, name, packages, leftOut: [], returned });
    const verify = `cli.ts schema ${given.join(" ")}`;

    const report = { ...reportOf(loaded, target, verify, file), marks: marksIn(loaded) };
    const { text, status } = answer(report, { isJson: values.json });
    const blood = loaded.kind === "read" ? loaded.blood : "";

    if (values.out !== undefined && blood !== "") writeFileSync(resolve(values.out), `${blood}\n`);

    if (values.json) console.log(text);
    else {
      if (values.out === undefined && blood !== "") console.log(blood);

      for (const one of loaded.kind === "read" ? loaded.read : [])
        if (one.dates.length > 0)
          console.error(
            `dates  ${titleOf(one)}: ${one.dates.map((at) => at || "the value itself").join(", ")}`,
          );

      for (const { of, at, kind } of report.marks)
        console.error(`mark  ${of}: ${at === "" ? "the answer itself" : at} is a ${kind}`);
      console.error(text);
    }

    return status;
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/** Which places of each answer need a line in `meta`: for the transport, as data. */
const marksIn = (loaded: Loaded) =>
  loaded.kind === "failed"
    ? []
    : loaded.read.flatMap((one) => one.marks.map((mark) => ({ of: titleOf(one), ...mark })));

function reportOf(loaded: Loaded, target: string, verify: string, file: string): Report {
  const without = loaded.leftOut.length === 0 ? "" : ` (${loaded.leftOut.length} files left out)`;

  if (loaded.kind === "failed")
    return {
      asked: [{ name: target, isDone: false, said: "the file could not be loaded" }],
      findings: [],
      unchecked: [`${target} fails while it is loaded${without}: ${loaded.message}`],
    };

  if (loaded.read.length === 0)
    return {
      asked: [
        { name: target, isDone: false, said: `not there. There is: ${loaded.names.join(", ")}` },
      ],
      findings: [],
      unchecked: [],
    };

  return {
    asked: loaded.read.map((one) => ({
      name: titleOf(one),
      isDone: one.problems.length === 0,
      said: saidOf(one),
    })),
    findings: loaded.read.flatMap((one) => {
      const place = { about: titleOf(one), file, line: one.line, column: one.column, verify };

      return [
        ...findingsOf(one.problems, place),
        ...asksOf(one.transport, place),
        ...warningsOf(one.wider, place),
      ];
    }),
    unchecked: [],
  };
}
