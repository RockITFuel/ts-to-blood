import ts from "typescript";
import type { Guard } from "./model.ts";
import { AppSource } from "./reader/source.ts";
import { Reading, type Way } from "./reader/reading.ts";
import type { EntryRead, EntryShape } from "./reader/types.ts";

export type { AskedGroup, EntryRead, EntryShape, Told, ToldKind } from "./reader/types.ts";

/**
 * Reads which rights a procedure asks, out of its middleware and its handler, for any app that says which functions are its
 * guards. It follows calls into the source of the app with their arguments, and three shapes of a guard: one in the middleware,
 * one that throws or fails, and one that gives yes or no to code that refuses.
 *
 * A right only counts when every way through asks it. Whatever it cannot follow is told, with its place: that is a question for
 * a person and never "no right is asked".
 */

export class GuardReader {
  readonly #source: AppSource;

  constructor(
    checker: ts.TypeChecker,
    guards: readonly Guard[],
    shape: EntryShape,
    /** The path of a file as people name it. */
    placeOf: (file: ts.SourceFile) => string,
  ) {
    this.#source = new AppSource(checker, guards, shape, placeOf);
  }

  /** `call` is the call that takes the handler: `procedure.use(…).handler(…)`. */
  read(call: ts.CallExpression): EntryRead {
    const reading = new Reading(this.#source);
    const way: Way = { unless: [], depth: 0 };
    const top = reading.top();

    for (const step of this.#source.stepsOf(call.expression)) reading.runs(step, top, way);
    const [handler] = call.arguments;

    if (handler === undefined || reading.runs(handler, top, way) === false)
      reading.tell("no handler", "its handler is no function that can be read", call);

    return reading.done();
  }

  /** Every procedure of a file: the calls that take a handler at the end of a chain. */
  entriesIn(file: ts.SourceFile): readonly ts.CallExpression[] {
    return this.#source.entriesIn(file);
  }

  /** `src/teams.ts:12` */
  placeOf(node: ts.Node): string {
    return this.#source.placeOf(node);
  }
}
