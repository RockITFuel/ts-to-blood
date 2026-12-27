import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** What the histories in Vitest have to know of the run that started them. It is for one run, and is written before each. */
export interface Settings {
  /** The address of the bench. */
  readonly bench: string;
  readonly runs: number;
  /** Which package the histories are of. */
  readonly domain: string;
  /** For a subject that answers in the process of Vitest. */
  readonly inProcess?: {
    /** The moment of the start of a history. */
    readonly base: number;
    readonly database: string;
    readonly secret: string;
    readonly site: string;
  };
}

const FILE = join(import.meta.dirname, "../.cache/settings.json");

export function writeSettings(settings: Settings): void {
  mkdirSync(dirname(FILE), { recursive: true });
  // The secret signs the sessions of this one run, and is still nobody else's to read.
  writeFileSync(FILE, JSON.stringify(settings), { mode: 0o600 });
}

export function readSettings(): Settings {
  const settings: Settings = JSON.parse(readFileSync(FILE, "utf8"));

  return settings;
}
