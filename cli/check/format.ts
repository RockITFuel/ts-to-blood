/**
 * The one form in which every layer says what it cannot do for sure. It is written for an agent that
 * repairs it and checks at once, and it knows nothing of any layer: each fills it with its own words.
 */

/**
 * - `error`: it is refused, or does not translate;
 * - `ask`: a person decides. Stop there, and make nothing up;
 * - `warning`: it is accepted or proven, and can still be wrong.
 */
export type Kind = "error" | "ask" | "warning";

export type Layer = "types" | "pure" | "sql" | "access" | "handler";

interface FindingBase {
  /** Short and stable: a code never gets another meaning. */
  readonly code: string;
  readonly layer: Layer;
  /** What it is about, by the name that people ask for: a function, a query, a procedure. */
  readonly about: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
  /** The exact thing that is missing: `column app_user.phone`, `right quote.read`. Null when nothing is. */
  readonly missing: string | null;
  /** What TypeScript really does there; null when this layer did not find that out. */
  readonly does: string | null;
  /** What Blood does or gives in that place, in the same form as `does`: the statement with its parameters. */
  readonly blood?: string | null;
  /** Why Blood or the prover refuses it, or why it can be wrong. */
  readonly why: string;
  /** The smallest change, ready to paste where that is possible; null when none is known. */
  readonly change: string | null;
  /** What to look at before the change, for it could alter what the code does. */
  readonly lookAt: string | null;
  /** The exact command that shows that it is repaired. */
  readonly verify: string;
  /** Codes of the same `about` that have to be repaired together with this one. */
  readonly needs: readonly string[];
  /** What else that was asked for is done as well once everything of this `about` is repaired. */
  readonly frees?: readonly string[];
}

/**
 * `who` would see or do more by the change; null when nobody would. A change that opens access is a
 * question for a person and never a hint, so with a `who` it can only be an `ask`.
 */
export type Finding = FindingBase &
  (
    | { readonly kind: "ask"; readonly who: string | null }
    | { readonly kind: "error" | "warning"; readonly who: null }
  );

/** What became of one thing that was asked for. Helpers that went well are no answer about it. */
export interface Asked {
  readonly name: string;
  readonly isDone: boolean;
  /** One line: `400 questions, 0 different`, or `refused: record lock`. */
  readonly said: string;
}

export interface Report {
  readonly asked: readonly Asked[];
  readonly findings: readonly Finding[];
  /** What could not be looked at, and why. With one of these a report is never clean. */
  readonly unchecked: readonly string[];
  /** What was read, and what to run next: lines for a person, before the last one. */
  readonly notes?: readonly string[];
}

export interface AnswerOptions {
  readonly isJson?: boolean;
  /** Warnings get an exit status as well. */
  readonly isStrict?: boolean;
  /** How many of the `about`s the text shows; the last line and the JSON have them all. */
  readonly top?: number;
}

export const STATUS = {
  clean: 0,
  /** There is an `error` or an `ask`, or something asked for is not done: there is work to do. */
  found: 1,
  /** Nothing was found, and not everything was checked: that is not clean. */
  unchecked: 2,
  /** Only warnings, with `isStrict`. 3 is taken: the command line lacks something on this machine. */
  warned: 4,
} as const;

export type Status = (typeof STATUS)[keyof typeof STATUS];

const ORDER: readonly Kind[] = ["error", "ask", "warning"];

/** Work to do wins over what was not checked, and that wins over warnings: it is never read as clean. */
function statusOf({ asked, findings, unchecked }: Report, isStrict: boolean): Status {
  if (findings.some(({ kind }) => kind !== "warning")) return STATUS.found;

  // Nothing was asked, so nothing was answered.
  if (unchecked.length > 0 || asked.length === 0) return STATUS.unchecked;

  if (asked.some(({ isDone }) => isDone === false)) return STATUS.found;

  return isStrict && findings.length > 0 ? STATUS.warned : STATUS.clean;
}

const CHANGE_UNKNOWN: Readonly<Record<Kind, string>> = {
  error: "port by hand: no small change is known",
  ask: "none before a person has decided",
  warning: "none is known: read the code and decide",
};

function findingText(finding: Finding): string {
  const {
    kind,
    code,
    layer,
    file,
    line,
    column,
    missing,
    does,
    blood = null,
    why,
    change,
  } = finding;

  const { lookAt, who, verify, needs } = finding;
  const others = needs.filter((one) => one !== code);

  const parts: readonly (readonly [string, string | null])[] = [
    ["missing", missing],
    ["does", does],
    ["blood", blood],
    ["why", why],
    ["change", change ?? CHANGE_UNKNOWN[kind]],
    ["look at", lookAt],
    ["who", who === null ? null : `${who} would see or do more: needs a review`],
    ["needs", others.length === 0 ? null : `together with ${others.join(", ")}`],
    ["verify", verify],
  ];

  return [
    `  ${kind.toUpperCase()} ${code} (${layer})  ${file}:${line}:${column}`,
    ...parts.flatMap(([name, text]) => (text === null ? [] : [`    ${name.padEnd(8)}${text}`])),
  ].join("\n");
}

const counted = (count: number, name: string) => `${count} ${name}${count === 1 ? "" : "s"}`;

const MOST_NAMES = 5;

/** `planeSeries: 2 changes needed together; planeRows is done with it`. */
function headOf(own: readonly Finding[]): string {
  const [first] = own;
  const changes = own.filter(({ kind }) => kind !== "warning").length;
  const frees = first?.frees ?? [];
  const names = frees.slice(0, MOST_NAMES).join(", ");
  const more = frees.length > MOST_NAMES ? ` and ${frees.length - MOST_NAMES} more` : "";

  const parts = [
    ...(changes > 1 ? [`${changes} changes needed together`] : []),
    ...(frees.length === 0 ? [] : [`done with it: ${names}${more}`]),
  ];

  return `${first?.about ?? ""}:${parts.length === 0 ? "" : ` ${parts.join("; ")}`}`;
}

/** What was asked stands first, what stops somebody before what warns, and the last line counts all. */
function textOf({ asked, findings, unchecked, notes = [] }: Report, top: number): string {
  const sorted = ORDER.flatMap((kind) => findings.filter((one) => one.kind === kind));
  const groups = [...Map.groupBy(sorted, ({ about, file }) => `${file} ${about}`).values()];
  const left = groups.length - Math.min(top, groups.length);

  const counts = [
    ...ORDER.map((kind) => counted(findings.filter((one) => one.kind === kind).length, kind)),
    ...(unchecked.length === 0 ? [] : [`${unchecked.length} not checked`]),
  ];

  const lines = unchecked.map((one) => `NOT CHECKED: ${one}`);

  for (const { name, isDone, said } of asked)
    lines.push(`${isDone ? "done" : "NOT DONE"}  ${name}: ${said}`);

  for (const own of groups.slice(0, top)) lines.push("", headOf(own), ...own.map(findingText));

  if (left > 0) lines.push("", `${left} more: --top ${groups.length}, or --json.`);
  lines.push("", ...notes, counts.join(", "));

  return lines.join("\n");
}

export interface Answer {
  readonly text: string;
  readonly status: Status;
}

/** The one function to call: what to print, and the exit status. Both forms come from the same data. */
export function answer(
  report: Report,
  { isJson = false, isStrict = false, top = Number.POSITIVE_INFINITY }: AnswerOptions = {},
): Answer {
  const status = statusOf(report, isStrict);

  return {
    text: isJson ? JSON.stringify({ version: 1, status, ...report }, null, 2) : textOf(report, top),
    status,
  };
}
