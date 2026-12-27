import type { Finding } from "../../cli/check/format.ts";
import type { Problem } from "../core/planned.ts";
import type { Read } from "./load-form.ts";

/** Where a schema stands: JSON Schema keeps no lines, so who reads the contract says it. */
export interface Place {
  /** The procedure, by the name that people ask for. */
  readonly about: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly verify: string;
}

/** Losses that change what a handler gets, beside those that let a value in. */
const CHANGES: ReadonlySet<string> = new Set([
  "catch",
  "changed-before",
  "coerce",
  "default-made-anew",
  "transform",
  "value-changed",
]);

const TAKES_MORE: ReadonlySet<string> = new Set([
  "check-by-function",
  "date",
  "format-by-code",
  "pattern-flags",
  "second-schema",
  "unknown-check",
  "unknown-form",
  "unreadable-loss",
]);

function whyOf({ reason }: Problem): string {
  if (CHANGES.has(reason))
    return "JSON Schema does not say it, and the handler in Blood would get another value than in TypeScript";

  return TAKES_MORE.has(reason)
    ? "JSON Schema does not say it, and Blood would take what TypeScript refuses"
    : `Blood has no wire type for it: ${reason}`;
}

const changeOf = ({ reason, field }: Problem): string | null => {
  const place = field === "" ? "the value itself" : `\`${field}\``;

  if (CHANGES.has(reason))
    return `write it by hand at the start of the handler, on ${place}, before anything uses it`;

  return TAKES_MORE.has(reason)
    ? `write it by hand as a rule on ${place}: an \`impl Rule\` beside the wire types, or a refusal at the start of the handler`
    : null;
};

/** Every refusal of the reader in the one form of the tool (`cli/check/format.ts`). */
export const findingsOf = (problems: readonly Problem[], at: Place): readonly Finding[] =>
  problems.map((problem) => ({
    kind: "error",
    code: problem.reason.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-"),
    layer: "types",
    about: at.about,
    file: at.file,
    line: at.line,
    column: at.column,
    missing: problem.field === "" ? null : `the rule on ${problem.field}`,
    does: problem.detail === "" ? null : problem.detail,
    why: whyOf(problem),
    change: changeOf(problem),
    lookAt: null,
    who: null,
    verify: at.verify,
    needs: [],
  }));

/** What the transport has to do for an answer, and the contract cannot do. */
export const asksOf = (transport: readonly string[], at: Place): readonly Finding[] =>
  transport.map((task) => ({
    kind: "ask",
    code: "transport",
    layer: "types",
    ...at,
    missing: null,
    does: "oRPC sends a list beside the JSON, by which the client makes its own values again",
    why: `the transport has to do this: ${task}`,
    change: null,
    lookAt: "whether a client reads the value as more than its JSON",
    who: null,
    needs: [],
  }));

/** One for each value that was given for a narrower type, at the place where that happens. */
export const warningsOf = (wider: Read["wider"], at: Place): readonly Finding[] =>
  wider.map(({ keys, ...place }) => ({
    kind: "warning",
    code: "wider-than-its-type",
    layer: "types",
    ...at,
    ...place,
    missing: null,
    does: `sends also: ${keys.join(", ")}`,
    why: "the type that it is given for does not name them, so Blood does not send them",
    change: null,
    lookAt: "whether a client reads one of them, and whether they were meant to go out at all",
    who: null,
    needs: [],
  }));
