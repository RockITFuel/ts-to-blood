/**
 * Filters that combine freely give more texts than anybody can ask: ten of them give a thousand. Most
 * mistakes need one or two together, so each is asked on and off, and so is every pair of them.
 */

type Chosen = readonly boolean[];

/** What two filters are together, for every two: `0+ 3-` is the first one on and the fourth one off. */
const pairsIn = (chosen: Chosen): readonly string[] =>
  chosen.flatMap((one, first) =>
    chosen
      .slice(first + 1)
      .map((other, index) => `${first}${one ? "+" : "-"} ${first + 1 + index}${other ? "+" : "-"}`),
  );

function* everyChoice(count: number): Generator<Chosen> {
  for (let number = 0; number < 2 ** count; number += 1)
    yield Array.from({ length: count }, (_, index) => (number & (1 << index)) !== 0);
}

/** The filters of each request: every one on and off, and every two of them in all four ways. */
export function pairsOf<Filter extends object>(
  filters: readonly Filter[],
): readonly Partial<Filter>[] {
  if (filters.length > 12) throw new Error("More than 12 filters: split them");
  const choices = [...everyChoice(filters.length)];
  const left = new Set(choices.flatMap(pairsIn));
  const taken: Chosen[] = [];

  while (left.size > 0) {
    const [best] = choices
      .map((chosen) => ({ chosen, news: pairsIn(chosen).filter((pair) => left.has(pair)).length }))
      .toSorted((one, other) => other.news - one.news);

    if (best === undefined) break;
    taken.push(best.chosen);

    for (const pair of pairsIn(best.chosen)) left.delete(pair);
  }

  return taken.map((chosen) => {
    const all: Partial<Filter> = {};

    for (const [index, filter] of filters.entries())
      if (chosen[index] === true) Object.assign(all, filter);

    return all;
  });
}
