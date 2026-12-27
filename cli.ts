import { resolve } from "node:path";
import { parseArgs } from "node:util";

/**
 * ts-to-blood CLI: Spec-Extractor + Verifier for migrating TypeScript backends to Blood.
 *
 * Commands are loaded lazily so each subcommand only pulls the modules it uses.
 */

const HELP = `ts-to-blood — TypeScript to Blood migration toolkit (Spec-Extractor + Verifier)

Usage:
  bun cli.ts <command> <target> [options]

Commands:
  check <path>             Run migration gates (jobs, raw clocks, SQL coverage, access guards, type collapse)
  proc <name|path>         Extract per-procedure checklist (rights, DB reads/writes, outside calls, errors, repeats)
  schema <file>[:<name>]   Read Standard JSON Schema inputs & inferred TS outputs, emit Blood wire types
  sql <path>               Generate Blood SQL statement stubs & row structs from pg driver capture JSONL
  skeleton <path>          Emit Blood handler skeletons with compile-failing todo(...) stops for each outside call
  race <procedure>         Run two-writer concurrency race check against Postgres for captured writes
  help                     Show this help message

Options:
  --config <file>          Path to ts-to-blood.config.ts (defaults to sibling of --source-file)
  --source-file <file>     Path to source.json (defaults to config's source field or ./source.json)
  --capture <file|dir>     Path to pg capture JSONL file or directory (used by check, sql, race)
  --harness <file>         Two-writer harness module (used by race)
  --out <file|dir>         Write generated output to a file or directory (used by schema, sql, skeleton)
  --load <pkg>             Allow loading an extra package during schema extraction (repeatable)
  --source <worktree|pinned>  Inspect working tree (default) or pinned commit (used by check)
  --top <n>                Limit findings printed in text output (used by check)
  --strict                 Fail on warnings as well as errors/asks (used by check)
  --json                   Emit structured JSON report (used by check, proc, schema)

Examples:
  bun cli.ts check src --source-file examples/shop/source.json
  bun cli.ts proc ordersRouter.ship --source-file examples/shop/source.json
  bun cli.ts skeleton src/orders.ts --source-file examples/shop/source.json
  bun cli.ts schema src/tags.ts:tags.list --source-file contracts/standard/tests/app/source.json
`;

async function loadConfigOrExit() {
  const { loadedConfig } = await import("./app/load.ts");
  const { WrongConfig } = await import("./config.ts");

  try {
    return await loadedConfig();
  } catch (error) {
    if (error instanceof WrongConfig === false) throw error;
    console.error(error.message);

    return undefined;
  }
}

async function run(given: readonly string[]): Promise<number> {
  const [command, ...rest] = given;

  if (command === undefined || command === "help" || command === "-h" || command === "--help") {
    console.log(HELP);

    return 0;
  }

  if (command === "schema") return (await import("./contracts/standard/command.ts")).schema(rest);

  if (["check", "proc", "sql", "skeleton", "race"].includes(command) === false) {
    console.error(`Unknown command \`${command}\`. Run \`bun cli.ts help\` for usage.`);

    return 3;
  }

  const loaded = await loadConfigOrExit();

  if (loaded === undefined) return 3;

  const { values, positionals } = parseArgs({
    args: [...rest],
    options: {
      config: { type: "string" },
      "source-file": { type: "string" },
      source: { type: "string" },
      capture: { type: "string" },
      harness: { type: "string" },
      out: { type: "string" },
      top: { type: "string" },
      json: { type: "boolean", default: false },
      strict: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });

  const [target = ""] = positionals;

  if (command === "check") {
    const { check } = await import("./cli/check/index.ts");
    const { adapterOf } = await import("./app/adapter.ts");
    const { gatesFor } = await import("./app/run-gates.ts");

    const top = values.top === undefined ? 20 : Number(values.top);

    return check(
      target,
      {
        isJson: values.json,
        source: values.source,
        top: Number.isFinite(top) ? top : 20,
        isStrict: values.strict,
        gates: gatesFor(loaded, values.capture === undefined ? undefined : resolve(values.capture)),
      },
      await adapterOf(loaded),
    );
  }

  if (command === "proc") {
    const { proc } = await import("./app/checklist-command.ts");

    return proc(target, loaded, values.json);
  }

  if (command === "skeleton") {
    const { skeleton } = await import("./app/skeleton-command.ts");

    return skeleton(target, loaded, values.out);
  }

  if (command === "sql") {
    const { sql } = await import("./app/statements-command.ts");

    return sql(target, loaded, {
      capture: values.capture === undefined ? undefined : resolve(values.capture),
      out: values.out,
    });
  }

  if (command === "race") {
    const { race } = await import("./app/race-command.ts");

    return race(target, loaded, {
      capture: values.capture === undefined ? undefined : resolve(values.capture),
      harness: values.harness,
    });
  }

  return 3;
}

process.exitCode = await run(process.argv.slice(2));
