import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readConfig } from "../../config.ts";
import { proceduresOf } from "../procedures.ts";
import { openApp } from "../program.ts";
import { repeatsOf, repeatsWords } from "../repeats.ts";

/** One made-up procedure for each thing that can happen when a request comes twice. */

const config = await readConfig(join(import.meta.dir, "../../examples/shop/ts-to-blood.config.ts"));

const SOURCE = `
declare const procedure: { handler(run: (request: { input: Input }) => unknown): unknown };
type Input = { requestId?: string; id: string; name: string };
declare const db: any;
declare const eq: (column: unknown, value: unknown) => unknown;
declare const sql: (text: TemplateStringsArray, ...values: unknown[]) => unknown;
declare const hash: (text: string) => string;
declare const tableFor: (name: string) => unknown;
declare const pgTable: (name: string, columns: object, more?: unknown) => any;

const notes = pgTable("notes", { id: 1, name: 1 });
const stock = pgTable("stock", { id: 1, qty: 1 });

const idOf = (requestId: string) => "note-" + requestId;

const booked = async (requestId: string | undefined) => {
  if (requestId === undefined) return false;
  const [row] = await db.select().from(notes).where(eq(notes.id, idOf(requestId)));

  return row !== undefined;
};

export const router = {
  once: procedure.handler(async ({ input }) => {
    if (await booked(input.requestId)) return;
    await db.insert(notes).values({ id: idOf(input.requestId ?? ""), name: input.name });
  }),
  refused: procedure.handler(async ({ input }) => {
    const [row] = await db.select().from(notes).where(eq(notes.id, input.id));
    if (row) throw new Error("there already");
    await db.insert(notes).values({ id: input.id, name: input.name });
  }),
  nothing: procedure.handler(async ({ input }) => {
    await db.insert(notes).values({ id: input.id, name: input.name }).onConflictDoNothing();
  }),
  same: procedure.handler(async ({ input }) => {
    await db.update(notes).set({ name: input.name }).where(eq(notes.id, input.id));
  }),
  counted: procedure.handler(async ({ input }) => {
    await db.update(stock).set({ qty: sql\`qty + 1\` }).where(eq(stock.id, input.id));
  }),
  twice: procedure.handler(async ({ input }) => {
    await db.insert(notes).values({ id: crypto.randomUUID(), name: input.name });
  }),
  named: procedure.handler(async ({ input }) => {
    await db.insert(notes).values({ id: crypto.randomUUID(), name: input.requestId });
    const [row] = await db.select().from(notes).where(eq(notes.name, input.name));
    if (row) return;
  }),
  hashed: procedure.handler(async ({ input }) => {
    const key = hash(input.name);
    const [row] = await db.select().from(notes).where(eq(notes.id, key));
    if (row) return;
    await db.insert(notes).values({ id: key, name: input.name });
  }),
  imported: procedure.handler(async ({ input }) => {
    if (await booked(input.requestId)) return;
    await db.insert(stock).values({ id: crypto.randomUUID(), qty: 1 });
    await db.insert(notes).values({ id: idOf(input.requestId ?? ""), name: input.name });
  }),
  elsewhere: procedure.handler(async ({ input }) => {
    const table = tableFor(input.name);
    await db.insert(table).values({ id: input.id });
  }),
  removed: procedure.handler(async ({ input }) => {
    const [row] = await db.select().from(notes).where(eq(notes.id, input.id));
    if (!row) throw new Error("gone");
    await db.delete(notes).where(eq(notes.id, input.id));
  }),
  replaced: procedure.handler(async ({ input }) => {
    const [row] = await db.select().from(notes).where(eq(notes.id, input.id));
    if (!row) throw new Error("gone");
    await db.delete(notes).where(eq(notes.name, input.name));
  }),
  replayed: procedure.handler(async ({ input }) => {
    const [row] = await db.select().from(notes).where(eq(notes.id, input.id));
    if (row && row.name !== input.name) throw new Error("another one");
    await db.insert(notes).values({ id: input.id, name: input.name }).onConflictDoUpdate({});
  }),
  opened: procedure.handler(async ({ input }) => {
    const [row] = await db.select().from(notes).where(eq(notes.id, input.id));
    if (!row) throw new Error("gone");
    if (input.name) await db.delete(notes).where(eq(notes.id, input.id));
  }),
  deeper: procedure.handler(async ({ input }) => {
    const [row] = await db.select().from(notes).where(eq(notes.id, input.id));
    if (row) {
      if (row.name !== input.name) throw new Error("another one");
    }
    await db.insert(notes).values({ id: input.id, name: input.name });
  }),
  read: procedure.handler(async ({ input }) => db.select().from(notes).where(eq(notes.id, input.id))),
};
`;

test("each procedure says what a second request does, and only with its proof", () => {
  const folder = mkdtempSync(join(tmpdir(), "shop-repeats-"));

  try {
    writeFileSync(
      join(folder, "source.json"),
      JSON.stringify({ commit: "HEAD", repository: ".", folders: ["."], files: [] }),
    );
    writeFileSync(join(folder, "a.ts"), SOURCE);

    const app = openApp(config, join(folder, "source.json"));

    expect(
      Object.fromEntries(
        proceduresOf(app).map((one) => [
          one.name.replace("router.", ""),
          repeatsWords(repeatsOf(app, one.call)),
        ]),
      ),
    ).toEqual({
      once: "booked once, by requestId (a.ts:18); only when requestId is given; in Blood: permit.once + keep",
      refused: "second time refused (a.ts:29)",
      nothing: "booked once, by id (a.ts:34); in Blood: permit.once + keep",
      same: "writes the same row again (a.ts:37)",
      counted: "not known: no look-up, conflict rule or new row decides it",
      twice: "booked twice (a.ts:43)",
      // A field that is named requestId proves nothing by itself.
      named: "not known: a branch hangs on what is stored",
      hashed: expect.stringMatching(/^not known/u),
      imported: expect.stringMatching(/^not known/u),
      elsewhere: "not known: it writes to a table that is held in a value",
      removed: expect.stringMatching(/^second time refused/u),
      replaced: expect.stringMatching(/^not known/u),
      replayed: expect.stringMatching(/^not known/u),
      opened: expect.stringMatching(/^not known/u),
      deeper: expect.stringMatching(/^not known/u),
      read: "writes nothing",
    });
  } finally {
    rmSync(folder, { recursive: true });
  }
}, 30_000);
