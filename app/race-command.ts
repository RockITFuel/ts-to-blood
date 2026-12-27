import { resolve } from "node:path";
import { placeAt } from "../capture/src/places.ts";
import { twoWriters } from "../capture/src/two-writers.ts";
import { filesFor, sourceFiles } from "../cli/check/files.ts";
import { adapterOf } from "./adapter.ts";
import { reachedFrom } from "./calls.ts";
import type { Loaded } from "./load.ts";
import { proceduresOf } from "./procedures.ts";
import { openApp, positionOf } from "./program.ts";
import { notRaced, statusOf, type Harness } from "./race.ts";
import { placesOf } from "./sql.ts";
import { capturedFrom } from "./statements.ts";
import { linesIn } from "./statements-command.ts";

/** `cli.ts race <procedure> --capture <file|folder> --harness <file.ts>` */
export async function race(
  given: string,
  loaded: Loaded,
  {
    capture,
    harness,
  }: { readonly capture: string | undefined; readonly harness: string | undefined },
): Promise<number> {
  if (capture === undefined || harness === undefined) {
    console.error(
      "Give --capture <file|folder> of the TypeScript side and --harness <file.ts> with `export default { url, sides, reset, rows }`.",
    );

    return 3;
  }

  const adapter = await adapterOf(loaded);
  const all = sourceFiles("worktree", adapter);
  const isPath = given.includes("/");
  const { files: asked } = isPath ? filesFor(given, all, adapter) : { files: all };
  const app = openApp(loaded.config, loaded.sourceFile, asked);

  const found = proceduresOf(app, new Set(asked)).filter(
    ({ name }) => isPath || name === given || name.endsWith(`.${given}`),
  );

  if (found.length === 0) {
    console.error(`There is no procedure \`${given}\` in this source.`);

    return 1;
  }

  const places = app.files.flatMap((file) => placesOf(app, file));

  const own = places.filter(({ place }) =>
    found.some(({ call }) =>
      reachedFrom(app, [...app.source.stepsOf(call.expression), ...call.arguments]).some((one) => {
        const source = one.getSourceFile();
        const line = Number(place.slice(place.lastIndexOf(":") + 1));

        return (
          place.startsWith(`${app.pathOf(source)}:`) &&
          line >= positionOf(app, one).line &&
          line <= source.getLineAndCharacterOfPosition(one.end).line + 1
        );
      }),
    ),
  );

  const statements = capturedFrom(linesIn(capture)).statements.filter(
    ({ site }) => site !== null && placeAt(own, site) !== undefined,
  );

  const loadedHarness: { readonly default: Harness } = await import(resolve(harness));
  const report = await twoWriters({ ...loadedHarness.default, statements });
  const open = notRaced(statements, report);
  const differences = report.races.filter(({ difference }) => difference !== undefined);

  for (const { place, request, change, difference } of differences)
    console.log(
      `DIFFERS  ${place}  request ${request}, while another writer did: ${change}\n  ${difference}`,
    );

  for (const { place, why } of open) console.log(`NOT RACED  ${place}  ${why}`);

  const status = statusOf(report, open);

  console.log(
    `race ${given}: ${report.races.length} race(s), ${differences.length} differ, ${open.length} place(s) not raced, ${statements.length} captured statement(s)`,
  );

  return status;
}
