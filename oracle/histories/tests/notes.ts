import fc from "fast-check";
import type { Plan } from "../core/generate.ts";
import { isObject, made, type Json } from "../core/history.ts";
import type { Answer, App, Backend, Difference, Request } from "../core/play.ts";

/**
 * A minimal app without tenants or a database: notes that somebody writes, closes and changes. Two of them in memory
 * stand for the two servers. It demonstrates the thin adapter an app supplies to the generic harness.
 */

interface Note {
  readonly id: string;
  readonly text: string;
  readonly isClosed: boolean;
}

export type NoteFault = "changes-a-closed-note" | "anybody-closes" | "takes-two-at-once";

export function notes(name: string, fault?: NoteFault): Backend<Answer, readonly Note[]> {
  let stored: Note[] = [];
  let count = 0;

  const put = (note: Note) => {
    stored = [...stored.filter((one) => one.id !== note.id), note];

    return { status: 200, body: { id: note.id, text: note.text } };
  };

  const ask = async ({ operation, as, input }: Request): Promise<Answer> => {
    const text = String(input["text"] ?? "");
    const own = stored.find((note) => note.id === input["id"]);

    if (operation === "write") {
      const isTaken = stored.some((note) => note.text === text);

      // Another request can come in between, as between a query and a write.
      if (fault === "takes-two-at-once") await new Promise((resolve) => setTimeout(resolve, 1));

      if (isTaken) return { status: 409, body: { reason: "taken" } };

      count += 1;

      return put({ id: `${name}-${count}`, text, isClosed: false });
    }

    if (own === undefined) return { status: 404, body: { reason: "missing" } };

    if (operation === "close")
      return as === "owner" || fault === "anybody-closes"
        ? put({ ...own, isClosed: true })
        : { status: 403, body: { reason: "right" } };

    // Two notes never have one text, so that a judge can tell them apart without their ids.
    if (stored.some((note) => note.text === text && note.id !== own.id))
      return { status: 409, body: { reason: "taken" } };

    return own.isClosed && fault !== "changes-a-closed-note"
      ? { status: 409, body: { reason: "closed" } }
      : put({ ...own, text });
  };

  return {
    ask,
    written: () => Promise.resolve(stored),
    restore: () => {
      stored = [];

      return Promise.resolve();
    },
  };
}

/** In the order of their texts: which of two that came at once was stored first says nothing. */
const sorted = (rows: readonly Note[]) =>
  rows.toSorted((one, other) => (one.text < other.text ? -1 : Number(one.text > other.text)));

/** The ids are other ones on each side, so they are compared by their place in the sorted rows. */
const plain = (value: Json | readonly Note[], rows: readonly Note[]) =>
  sorted(rows).reduce(
    (text, note, index) => text.replaceAll(JSON.stringify(note.id), `"<note ${index}>"`),
    JSON.stringify(value),
  );

export const NOTES: App<Answer, readonly Note[]> = {
  name: "notes",
  known: [],
  reasonOf: ({ body }) => (isObject(body) ? String(body["reason"] ?? "") : ""),
  judge: () => (_, one, other) => {
    const pairs: readonly (readonly [string, string, string])[] = [
      ["the status", String(one.answer.status), String(other.answer.status)],
      ["the answer", plain(one.answer.body, one.rows), plain(other.answer.body, other.rows)],
      ["the notes", plain(sorted(one.rows), one.rows), plain(sorted(other.rows), other.rows)],
    ];

    return pairs.flatMap(([place, left, right]): readonly Difference[] =>
      left === right ? [] : [{ place, said: `${place}: ${left} and ${right}` }],
    );
  },
};

const ID = fc.constantFrom(made("write", "/id"), made("write", "/id", 1));

const TEXT = fc.constantFrom("a", "b", "c", "a long text");

export const planOf = (togetherOneIn = 0): Plan => ({
  actions: [
    {
      operation: "write",
      weight: 3,
      input: fc.record({ text: TEXT }),
      plain: { text: "a" },
      asked: [],
    },
    {
      operation: "close",
      weight: 2,
      input: fc.record({ id: ID }),
      plain: { id: made("write", "/id") },
      asked: [],
    },
    {
      operation: "change",
      weight: 3,
      input: fc.record({ id: ID, text: TEXT }),
      plain: { id: made("write", "/id"), text: "a" },
      asked: [],
    },
  ],
  people: fc.constantFrom("owner", "owner", "guest"),
  plainPerson: "owner",
  longest: 20,
  togetherOneIn,
});
