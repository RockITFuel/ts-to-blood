import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * Which TypeScript repository is inspected: `source.json`. Every slice reads it here,
 * so pointing at another commit or repository is a config change rather than a code edit.
 */
export interface SourceConfig {
  /** The pinned commit that a migration runs from. */
  readonly commit: string;
  /** The repository root, relative to the folder of `source.json`. */
  readonly repository: string;
  /** Source folders relative to the repository root. */
  readonly folders: readonly string[];
  /** Extra root files that influence analysis (e.g. `tsconfig.json`). */
  readonly files: readonly string[];
  /** Optional explicit list of translated folders and excluded patterns (tests, mocks, seeds). */
  readonly translated?: TranslatedFiles;
  /** Folders where ported Blood code lives. */
  readonly port?: readonly string[];
}

export interface TranslatedFiles {
  readonly folders: readonly string[];
  /** RegExp patterns of paths excluded from backend production code (tests, seeds, mocks, UI). */
  readonly leftOut: readonly string[];
}

/** Resolve `--source-file <path>` from argv, falling back to `source.json` in `cwd`. */
export function currentSourceFile(): string {
  const index = process.argv.indexOf("--source-file");
  const given = index === -1 ? undefined : process.argv[index + 1];

  if (given !== undefined) return resolve(given);

  const local = resolve("source.json");

  if (existsSync(local)) return local;

  return join(import.meta.dirname, "examples/shop/source.json");
}

export const readSourceConfig = (path = currentSourceFile()): SourceConfig =>
  JSON.parse(readFileSync(path, "utf8"));

export const repositoryRootOf = (sourceFile = currentSourceFile()): string =>
  resolve(dirname(sourceFile), readSourceConfig(sourceFile).repository);
