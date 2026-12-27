import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { filesFor, sourceFiles } from "../cli/check/files.ts";
import { adapterOf } from "./adapter.ts";
import type { Loaded } from "./load.ts";
import { openApp } from "./program.ts";
import { skeletonOf } from "./skeleton.ts";

/** `cli.ts skeleton <file|folder> [--out <dir>]` */
export async function skeleton(
  given: string,
  loaded: Loaded,
  out: string | undefined,
): Promise<number> {
  const adapter = await adapterOf(loaded);
  const { files: asked } = filesFor(given, sourceFiles("worktree", adapter), adapter);
  const app = openApp(loaded.config, loaded.sourceFile, asked);
  const { files, calls } = skeletonOf(app, new Set(asked));

  if (out === undefined)
    console.log(files.map(({ path, text }) => `// ${path}\n${text}`).join("\n"));
  else {
    mkdirSync(out, { recursive: true });

    for (const { path, text } of files) writeFileSync(join(out, path), text);
  }

  console.error(
    `skeleton: ${calls.length} calls outside, each a stop. It is not a translation: \`blood check\` refuses it until every part is written.`,
  );

  return 0;
}
