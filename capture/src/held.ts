import type { Names } from "./rows.ts";
import type { Parameter, Sent } from "./statement.ts";

/** What an adapter knows of one place: what TypeScript is expected to send, and what Blood has for it. */
export interface Expected {
  /** Every text that a static reader finds for the place; none when nobody read it. */
  readonly texts: readonly string[];
  /** Whether those are all texts there can be. */
  readonly isClosed: boolean;
  /** What another check says of the place, to hold beside what is seen here. */
  readonly provenAs: string;
}

export interface BloodStatement {
  readonly name: string;
  readonly sql: string;
  /** For `$1`, `$2` ..: the value that TypeScript had for it. */
  readonly values: readonly Parameter[];
  /** What Blood calls each column of TypeScript, in order, where the names are not the same. */
  readonly names?: Names;
}

/**
 * The statement for what TypeScript sent, or why there is none that can be asked. `earlier` is what the
 * same request sent before it: a value that this one leaves out, such as the tenant, stands there.
 */
export type BloodFor = (sent: Sent, earlier: readonly Sent[]) => BloodStatement | string;
