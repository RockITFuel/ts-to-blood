import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { readConfig, WrongConfig, type ToolConfig } from "../config.ts";

/**
 * Which config and which `source.json` belong to this call: `--config`, else `ts-to-blood.config.ts` beside the source file.
 * A repository without one is an error. Nothing here may eagerly read a default `source.json`.
 */

export interface Loaded {
  readonly config: ToolConfig;
  readonly sourceFile: string;
}

const HERE = resolve(import.meta.dirname, "..");

const given = (flag: string): string | undefined => {
  const at = process.argv.indexOf(flag);
  const value = at === -1 ? undefined : process.argv[at + 1];

  return value === undefined ? undefined : resolve(value);
};

async function load(): Promise<Loaded> {
  const named = given("--source-file");

  const path =
    given("--config") ?? join(named === undefined ? HERE : dirname(named), "ts-to-blood.config.ts");

  const config = await readConfig(path);
  const sourceFile = named ?? resolve(dirname(path), config.source ?? "source.json");

  if (existsSync(sourceFile) === false)
    throw new WrongConfig(
      `${path}: there is no ${sourceFile}. Name the source with source: "source.json" or --source-file <file>`,
    );

  // Everything that is loaded from here on reads the same source.
  if (named === undefined) process.argv.push("--source-file", sourceFile);

  return { config, sourceFile };
}

let loading: Promise<Loaded> | undefined;

export const loadedConfig = (): Promise<Loaded> => (loading ??= load());
