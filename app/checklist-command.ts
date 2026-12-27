import { filesFor, sourceFiles } from "../cli/check/files.ts";
import { adapterOf } from "./adapter.ts";
import { checklistOf, checklistText } from "./checklist.ts";
import type { Loaded } from "./load.ts";
import { proceduresOf } from "./procedures.ts";
import { openApp } from "./program.ts";

/** `cli.ts proc <name|file|folder> --config <file>` */
export async function proc(given: string, loaded: Loaded, isJson: boolean): Promise<number> {
  const adapter = await adapterOf(loaded);
  const all = sourceFiles("worktree", adapter);
  const isPath = given.includes("/") || all.some((file) => file.endsWith(given));
  const { files: asked } = isPath ? filesFor(given, all, adapter) : { files: all };
  const app = openApp(loaded.config, loaded.sourceFile, asked);

  const found = proceduresOf(app, new Set(asked)).filter(
    ({ name }) => isPath || name === given || name.endsWith(`.${given}`),
  );

  if (found.length === 0) {
    console.error(`There is no procedure \`${given}\` in this source.`);

    return 1;
  }

  const lists = found.map((procedure) => checklistOf(app, procedure));

  console.log(isJson ? JSON.stringify(lists, null, 2) : lists.map(checklistText).join("\n\n"));

  return 0;
}
