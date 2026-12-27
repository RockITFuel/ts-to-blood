import type { Category } from "../../app/calls.ts";
import type { ToolConfig } from "../../config.ts";
import type { TextFile } from "../verify/translation.ts";
import { oneLine, type OpenPart } from "./open-parts.ts";

/**
 * Calls that leave the program: a library that talks to a server, the network, a file, a queue, a mail. Each one has a stop of
 * its own in Blood, and none is ever a comment alone. `blood check` then is the complete list of what is not ported yet.
 *
 * Whoever writes the skeleton of a handler takes the stop of a call from here as well: `outsideStop` gives the part, `openLine`
 * the line that stands in its place, `openFiles` the functions, and `missingStops` says what fell out on the way.
 */

export type EffectKind =
  | "mail"
  | "service"
  | "job"
  | "wake"
  | "file"
  | "process"
  | "stream"
  | "unknown";

const OUTSIDE: ReadonlySet<EffectKind> = new Set([
  "mail",
  "service",
  "job",
  "wake",
  "file",
  "process",
  "stream",
  // Nobody could say what it does, so it can be any of these.
  "unknown",
]);

export interface OutsideCall {
  readonly kind: EffectKind;
  readonly call: string;
  readonly file: string;
  readonly line: number;
}

export const isOutside = ({ kind }: Pick<OutsideCall, "kind">): boolean => OUTSIDE.has(kind);

export const portOf = (
  { call }: Pick<OutsideCall, "call">,
  { outside }: ToolConfig,
): string | undefined => outside.find(({ matches }) => matches.test(call))?.port;

/** A call classified either by `kind` or by `app/calls.ts` (`category`). */
export type Stopped = Pick<OutsideCall, "call" | "file" | "line"> &
  ({ readonly kind: EffectKind } | { readonly category: Category });

const OF_KIND: Partial<Record<EffectKind, Category>> = {
  mail: "MAIL",
  service: "SDK",
  job: "QUEUE",
  wake: "QUEUE",
  file: "FILE",
  process: "PROCESS",
  stream: "REALTIME",
  unknown: "UNKNOWN",
};

const categoryOf = (call: Stopped): Category =>
  "category" in call ? call.category : (OF_KIND[call.kind] ?? "UNKNOWN");

/** The same text for the same call, wherever its stop is written: it is counted by this. */
const calledAt = (call: Stopped) =>
  `${categoryOf(call)}: ${oneLine(call.call)} at ${call.file}:${call.line} — `;

/** What every stop of such a call begins with: `MAIL: Mailer.send at x.ts:12 — port app.Mailer`. */
export function outsideWords(call: Stopped, config: ToolConfig): string {
  const port = portOf(call, config);

  return `${calledAt(call)}${port === undefined ? "no port yet: write one in Blood" : `port ${port}`}`;
}

export interface StopOptions {
  readonly name: string;
  /** What else somebody has to know: when it runs, and what goes before it. */
  readonly more?: string;
  /** The Blood type that the code goes on with; without it the call is only done. */
  readonly gives?: string;
}

/** The one part for a call that leaves the program. */
export const outsideStop = (
  call: Stopped,
  config: ToolConfig,
  { name, more = "", gives }: StopOptions,
): OpenPart => ({
  kind: "effects",
  name,
  why: `${outsideWords(call, config)}${more === "" ? "" : `. ${more}`}`,
  at: `${call.file}:${call.line}`,
  gives,
});

/** Up to the first quote stand the name of the part and the type that it gives, which can hold brackets itself. */
const STOP =
  /\btodo\s*<[^"\n]*>\s*\(\s*"((?:MAIL|FILE|HTTP|QUEUE|PROCESS|REALTIME|SDK|UNKNOWN): (?:[^"\\]|\\.)*? — )/gu;

const withoutComments = (code: string) => code.replaceAll(/^\s*\/\/.*$/gmu, "");

/** How often each call has a stop in these files. A comment is none. */
export function stopsIn(files: readonly TextFile[]): ReadonlyMap<string, number> {
  const count = new Map<string, number>();

  for (const { path, text } of files)
    if (path.endsWith(".blood"))
      for (const [, words = ""] of withoutComments(text).matchAll(STOP)) {
        const plain = words.replaceAll(/\\(["\\$])/gu, "$1").replaceAll("$$", "$");
        count.set(plain, (count.get(plain) ?? 0) + 1);
      }

  return count;
}

/** Calls of the source without a stop in the Blood that was written for it. Each of them would be forgotten in silence. */
export function missingStops<Call extends Stopped>(
  calls: readonly Call[],
  files: readonly TextFile[],
): readonly Call[] {
  const left = new Map(stopsIn(files));

  return calls.filter((call) => {
    const words = calledAt(call);
    const count = left.get(words) ?? 0;
    left.set(words, count - 1);

    return count <= 0;
  });
}
