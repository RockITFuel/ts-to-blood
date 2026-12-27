import type { Played } from "./bench.ts";
import type { Action } from "./generate.ts";
import type { History } from "./history.ts";

/**
 * Drawn histories leave out some person with some action, by chance, and nobody would know. So everybody does everything once
 * before anything is drawn, from a list that was made beforehand.
 */

export interface Wish {
  readonly kind: string;
  readonly operation: string;
  readonly history: History;
}

export const everybodyAsks = (
  actions: readonly Action[],
  people: Readonly<Record<string, readonly string[]>>,
): readonly Wish[] =>
  Object.entries(people).flatMap(([kind, all]) =>
    all.flatMap((as) =>
      actions.flatMap(({ operation, plain, asked }) =>
        [plain, ...asked].map((input) => ({
          kind,
          operation,
          history: [{ operation, as, input }],
        })),
      ),
    ),
  );

/** Every kind of person with every action that did not get to an answer that was judged. */
export function neverAsked(wishes: readonly Wish[], played: readonly Played[]): readonly string[] {
  const judged = new Set(
    played.flatMap(({ history, verdict }) =>
      history.slice(0, verdict.judged).map(({ operation, as }) => `${operation} ${as}`),
    ),
  );

  return [
    ...new Set(
      wishes.flatMap(({ kind, operation, history }) =>
        history.every(({ as }) => judged.has(`${operation} ${as}`))
          ? []
          : [`${operation}: ${kind}`],
      ),
    ),
  ];
}
