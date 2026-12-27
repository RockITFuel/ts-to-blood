import { LONGEST } from "@app/limits";
import { z } from "zod";
import { database, open } from "./base";

export const Title = z.string().max(LONGEST);

const made = new Date(0);

interface Shown {
  readonly title: string;
}

const row = { title: "a", secret: "s", by: { name: "ann" } };

function shownOf(rows: readonly (typeof row)[]): readonly Shown[] {
  return rows;
}

const shorten = (one: Shown) => ({ ...one, title: one.title.trim() });

async function find(): Promise<Shown> {
  return { ...row };
}

export const tags = {
  list: open.input(z.object({ title: Title.optional() })).handler(async ({ input }) => ({
    items: [{ title: input.title ?? "", made }],
  })),
  save: open
    .input(z.object({ title: Title.refine((title) => title !== "none") }))
    .handler(() => JSON.parse(database())),
  shown: open.input(z.object({})).handler(async () => ({ all: shownOf([row]), one: await find() })),
  given: open.input(z.object({})).handler(() => shorten(row)),
  exact: open.input(z.object({})).handler((): Shown => ({ title: row.title })),
  kinds: open.input(z.object({})).handler(() => ({ ids: new Set(["a"]), count: 12n })),
  untagged: open
    .input(z.object({}))
    .handler((): { readonly at: Date } | { readonly title: string } => ({ at: made })),
};
