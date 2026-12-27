import type { Kind, Layer } from "./format.ts";

/**
 * What the check has to know of a repository. Everything else in this folder is the same for every
 * TypeScript repository: another one gives its own value of this type.
 */

export interface LayerFinding {
  readonly layer: Layer;
  /** `ask` where a person has to decide first, `warning` where there is Blood that somebody has to read. */
  readonly kind: Kind;
  readonly file: string;
  readonly line: number;
  /** Short and stable, as the codes of `advice.ts`. */
  readonly code: string;
  /** The query, the contract or the procedure that it is about. */
  readonly inside: string;
  readonly reason: string;
  /** What to do about it; null where that is not known. */
  readonly change: string | null;
  /** The command that says more of it than this report. */
  readonly more: string | null;
}

/** What another reader than the translator of functions says of the same target. */
export interface LayerReport {
  /** `queries`, `contracts`, `handlers`. */
  readonly name: string;
  /** How many of its things the target has. */
  readonly items: number;
  readonly findings: readonly LayerFinding[];
  /** Where it read this: `the report of commit e30499bfec`. It is not made again by the check. */
  readonly basis: string;
  /** Files that are not as they were then, so what is said of them can be out of date. */
  readonly changed: readonly string[];
}

export interface NamedFiles {
  readonly name: string;
  readonly files: readonly string[];
  readonly notes: readonly string[];
}

export interface Adapter {
  /** The files of a name that is no path, such as a domain; undefined when there is no such name. */
  readonly filesOfName: (name: string, all: readonly string[]) => NamedFiles | undefined;
  /** Whether a file is no source at all: a test, a table of cases. */
  readonly isLeftOut: (file: string) => boolean;
  /**
   * The modules that reach out of the program: a database client, a server. A function that uses one
   * is read by another layer, and is no finding here.
   */
  readonly outside: RegExp;
  /** The check goes on with its gates when the pure functions cannot be read, and says so. */
  readonly isPureOptional?: boolean;
  /** The other layers, for this target; empty when nobody read them. */
  readonly layersOf: (
    name: string,
    files: readonly string[],
    isPinned: boolean,
  ) => Promise<readonly LayerReport[]>;
}
