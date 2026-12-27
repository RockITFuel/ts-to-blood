/** The same work for each of them, one after the other. What a history does depends on what it did before. */
export async function inSequence<In, Out>(
  items: Iterable<In>,
  work: (item: In, index: number) => Promise<Out>,
): Promise<readonly Out[]> {
  const done: Out[] = [];

  await [...items].reduce(async (before, item, index) => {
    await before;
    done.push(await work(item, index));
  }, Promise.resolve());

  return done;
}
