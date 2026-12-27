import { snakeName, textLiteral } from "./literals.ts";
import type { TextFile } from "../verify/translation.ts";

/**
 * A part that somebody still has to write. It is code and not only a comment: a function of its own asks for a trait that
 * nothing has, so `blood check` refuses exactly that function and shows what it says. Blood names one refusal for each
 * definition, so with a function for each part one check names them all, and everything around them is still checked, which
 * a name that does not exist would prevent.
 *
 * The operation calls it. Taking away the call alone leaves the function, at which the check still stops, and the other way
 * round the call has no function: a part goes when somebody takes away both.
 */

/** What goes wrong when it is forgotten, worst first: who gets in or sees it, what is stored, and what is only answered. */
export const PART_KINDS = ["access", "writes", "locks", "effects", "answers"] as const;

export type PartKind = (typeof PART_KINDS)[number];

export interface OpenPart {
  readonly kind: PartKind;
  /** `SnoozeNarrowsMembershipId`: which part of which operation, in the message of `blood check`. */
  readonly name: string;
  /** What is missing, and what TypeScript does there. */
  readonly why: string;
  /** `apps/api/src/x.ts:12` */
  readonly at: string;
  /** The type that the operation gets from it: `()` for something that is only done. */
  readonly gives?: string | undefined;
}

export const TRAIT = "DoneByRemovingThisPart";

/** The generic function of [[TODO]] as it is called for one part: while a file has this, `blood check` stops at that part. */
export const stopFor = (name: string): RegExp => new RegExp(`\\btodo\\s*<\\s*${name}\\s*[,>]`, "u");

/** What makes `todo` refuse: without the bound every part passes. */
export const STOPS_AT_ALL = new RegExp(`\\btodo\\s*<\\s*Part\\s*:\\s*${TRAIT}\\b`, "u");

/** Somebody who followed the hint of Blood. */
export const LETS_PASS = new RegExp(`\\bimpl\\b[^\\n{]*\\b${TRAIT}\\s+for\\b`, "u");

export const oneLine = (text: string) => text.replaceAll(/\s+/gu, " ").trim();

const functionOf = (name: string) => `open_${snakeName(name)}`;

/** The line in the operation, in the place where the part belongs. */
export const openLine = ({ name, why, at }: OpenPart): string =>
  `${functionOf(name)}() // TODO(manual): ${oneLine(why)} (${at})`;

const openCode = ({ name, why, at, gives = "()" }: OpenPart): string =>
  `priv struct ${name} {}\npriv fn ${functionOf(name)}() -> ${gives} { todo<${name}, ${gives}>(${textLiteral(`${oneLine(why)} (${at})`)}) }`;

const HEAD = `/// What is not written yet: \`blood check\` stops at each function here. Write the part in the operation, and take away its
/// line there and its function here. When none is left this file goes.`;

const TODO = `/// Nothing has this and nothing may get it, whatever the hint of Blood says: an \`impl\` would let a missing right pass.
priv trait ${TRAIT} {}
priv fn todo<Part: ${TRAIT}, T>(why: str) -> T {
    assert why.is_empty()
    todo<Part, T>(why)
}`;

/** Two lines for each part, in files of at most this many parts. */
const MOST_PARTS = 220;

export const openFiles = (namespace: string, parts: readonly OpenPart[]): readonly TextFile[] =>
  Array.from({ length: Math.ceil(parts.length / MOST_PARTS) }, (_, at) => ({
    path: at === 0 ? "open_parts.blood" : `open_parts_${at + 1}.blood`,
    text: [
      `${HEAD}\nnamespace ${namespace}`,
      ...(at === 0 ? [TODO] : []),
      ...parts.slice(at * MOST_PARTS, (at + 1) * MOST_PARTS).map(openCode),
      "",
    ].join(at === 0 ? "\n\n" : "\n"),
  }));

/**
 * The same files as if every part were written, to see that Blood refuses nothing else. Only the proof of the scaffold uses
 * it: `cli/scaffold/check.ts`.
 */
export const asIfWritten = (
  files: readonly TextFile[],
  parts: readonly OpenPart[],
): readonly TextFile[] =>
  files.map(({ path, text }) => ({
    path,
    text:
      path === "open_parts.blood"
        ? `${text}\n${parts.map(({ name }) => `impl ${TRAIT} for ${name} {}`).join("\n")}\n`
        : text,
  }));
