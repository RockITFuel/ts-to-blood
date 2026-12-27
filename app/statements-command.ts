import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { linesOf } from "../capture/src/statement.ts";
import { filesFor, sourceFiles } from "../cli/check/files.ts";
import { adapterOf } from "./adapter.ts";
import type { Loaded } from "./load.ts";
import { proceduresOf } from "./procedures.ts";
import { openApp } from "./program.ts";
import { capturedFrom, overviewOf } from "./statements.ts";

/** `cli.ts sql <file|folder> --capture <file|folder> [--out <dir>]` */

export const linesIn = (path: string) =>
  (statSync(path).isDirectory()
    ? readdirSync(path, { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => join(path, name))
    : [path]
  ).flatMap((file) => linesOf(readFileSync(file, "utf8")));

export async function sql(
  given: string,
  loaded: Loaded,
  { capture, out }: { readonly capture: string | undefined; readonly out: string | undefined },
): Promise<number> {
  const adapter = await adapterOf(loaded);
  const { files: asked } = filesFor(given, sourceFiles("worktree", adapter), adapter);
  const app = openApp(loaded.config, loaded.sourceFile, asked);
  const captured = capturedFrom(capture === undefined ? [] : linesIn(capture));

  const { procedures } = overviewOf(
    app,
    proceduresOf(app, new Set(asked)),
    captured,
    `cli.ts sql ${given}`,
  );

  if (out !== undefined) mkdirSync(out, { recursive: true });

  for (const { name, blood } of procedures)
    if (out === undefined) console.log(`${blood}\n`);
    else
      writeFileSync(
        join(out, `${name.replaceAll(/[^\w.-]/gu, "_")}.blood`),
        `namespace statements\n\n${blood}\n`,
      );

  const open = procedures.reduce((count, one) => count + one.findings.length, 0);

  console.error(
    `sql: ${procedures.length} procedure(s), ${captured.statements.length} captured statement(s), ${open} place(s) not shown`,
  );

  for (const { name, findings } of procedures)
    for (const { code, kind, file, line } of findings)
      console.error(`${kind.toUpperCase()} ${code}  ${file}:${line}  (${name})`);

  return procedures.some(({ findings }) => findings.some(({ kind }) => kind === "error")) ? 1 : 0;
}
