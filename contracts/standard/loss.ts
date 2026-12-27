/**
 * What a schema asks and JSON Schema does not say. JSON Schema has no word for a check by a
 * function, for a change of the value while it is read, or for a date, and the libraries leave them
 * out without an error. The adapter of a library writes each of them beside the place it is about,
 * under this key, and the reader makes a refusal of every one: Blood would accept what TypeScript
 * refuses, and nobody would know.
 */
export const NOT_SAID = "x-not-said";

/** Beside a text: it is a moment in UTC. JSON Schema can only say how such a text looks. */
export const MOMENT = "x-moment";

/**
 * Beside a place: the client makes another value of it, for the transport says so in a list beside
 * the JSON (`meta` of oRPC). It changes nothing about the JSON itself.
 */
export const MARK = "x-mark";

/** `undefined`: only in a list, and only where the value is not there; the JSON has `null`. */
export type MarkKind = "date" | "set" | "bigint" | "undefined";

export interface Loss {
  /** Short and stable; the counts go by it. */
  readonly code: string;
  /** What TypeScript does there, in its own code where that can be had. */
  readonly does: string;
}
