/** Statements share one connection and one state: each waits for the one before it. */
export const inOrder = <Item>(
  items: Iterable<Item>,
  work: (item: Item) => Promise<void>,
): Promise<void> =>
  [...items].reduce(async (before, item) => {
    await before;
    await work(item);
  }, Promise.resolve());
