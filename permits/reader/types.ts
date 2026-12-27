import type { AskedRight } from "../model.ts";

export interface EntryShape {
  /** Methods of the chain that put a guard before the handler: `use`. */
  readonly middleware: readonly string[];
  /** Methods of the chain that take the handler: `handler`, `query`. */
  readonly handler: readonly string[];
  /**
   * The names that a chain of a procedure starts with, such as `builder`; a constant of the same file that starts with one
   * counts as well. Without it every call of a handler method counts, also `Layer.effect(..)` of a library.
   */
  readonly roots?: readonly string[];
  /** Functions that refuse when their answer is given back or yielded, beside `throw`: `fail`. */
  readonly fails?: readonly string[];
  /** Whether `yield* new Refused()` refuses, as in Effect. */
  readonly yieldsErrors?: boolean;
  /** Functions of libraries that run what they are given, once and at once: `tryPromise`. */
  readonly runs?: readonly string[];
  /** Functions that give back the function that they are given: `memo(() => …)`. */
  readonly wraps?: readonly string[];
  /** Functions that turn a yes into a no: `not`. */
  readonly negates?: readonly string[];
}

/** One of `any` is enough. */
export interface AskedGroup {
  readonly any: readonly AskedRight[];
  readonly at: string;
}

export type ToldKind =
  /** A guard whose right does not stand in its arguments. */
  | "guard not read"
  /** The right is only asked on a condition. */
  | "on a condition"
  /** Nobody saw what the code does with the yes or no. */
  | "answer not followed"
  /** A call into code of the app without a body that can be found. */
  | "call not followed"
  /** The code refuses by who somebody is, and no guard says which right that is. */
  | "refuses by who asks"
  /** It is no function that can be read. */
  | "no handler";

export interface Told {
  readonly kind: ToldKind;
  readonly words: string;
  readonly at: string;
  readonly right?: AskedRight;
}

export interface EntryRead {
  readonly rights: readonly AskedGroup[];
  readonly told: readonly Told[];
}
