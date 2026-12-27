import type { GatesOf } from "../cli/check/index.ts";
import { gatesOf } from "./gates.ts";
import type { Loaded } from "./load.ts";
import { openApp } from "./program.ts";

/** The gates of the repository of a config, for `check`. The program is only opened when they are asked. */
export const gatesFor =
  ({ config, sourceFile }: Loaded, capture: string | undefined): GatesOf =>
  (asked, translated, given) =>
    gatesOf(openApp(config, sourceFile, asked), {
      asked,
      translated,
      capture,
      verify: `cli.ts check ${given}`,
    });
