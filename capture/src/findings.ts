import type { Finding, Kind, Report } from "../../cli/check/format.ts";
import type { Expected } from "./held.ts";
import { type Place, placeAt } from "./places.ts";
import type { Probed } from "./probe.ts";
import type { Held, Replayed } from "./replay.ts";
import { shapeOf } from "./shapes.ts";

/**
 * What a capture says of a source: per place what was reached, and an error for everything that is not
 * shown to be the same, in the one form that all layers have (`cli/check/format.ts`).
 */

export type Code =
  /** No input came here, so nothing is known of it. */
  | "SQL_NOT_REACHED"
  /** It ran, and TypeScript never found a row: that both find none shows little. */
  | "SQL_NEVER_A_ROW"
  /** TypeScript sends more than one text from here, and one of them was not seen or has no Blood. */
  | "SQL_SHAPE_VARIES"
  | "SQL_DIFFERS"
  /** TypeScript finds rows, and Blood none for any input. */
  | "SQL_ALWAYS_EMPTY"
  /** TypeScript sends it, and nothing of Blood can be asked. */
  | "SQL_MISSING"
  /** Nothing shows that a condition matters, so a Blood without it would look the same. */
  | "SQL_CONDITION_UNPROVEN"
  /** Blood demands something that TypeScript does not, so somebody can lose rows. */
  | "SQL_ASKS_MORE";

export interface PlaceReport {
  readonly place: string;
  readonly inside: string;
  readonly method: string;
  readonly provenAs: string;
  readonly times: number;
  /** Texts that were seen, and those that a static reader expects. */
  readonly shapes: number;
  readonly expected: number;
  readonly withRows: number;
  readonly held: number;
  readonly differences: number;
  /** Conditions of all its texts, and by what each is shown to matter. */
  readonly conditions: number;
  readonly byInput: number;
  readonly byMadeRow: number;
}

export interface CaptureReport extends Report {
  readonly places: readonly PlaceReport[];
  /** Statements from the source that no place of the list explains: then the list has a gap. */
  readonly unplaced: readonly string[];
}

export interface Checked extends Replayed {
  readonly places: readonly Place[];
  /** Whether a column says of whom a row is: a condition on it that nobody sees is a leak. */
  readonly isOfSomebody: (table: string, column: string) => boolean;
  readonly expectedAt: (place: string) => Expected;
  /** The command that shows whether one is repaired. */
  readonly verify: string;
  /** Requests that were written and never sent, by their operation: a place behind one was not asked. */
  readonly skipped?: Readonly<Record<string, number>>;
  /** Places whose filters were asked in pairs: each on and off, and every two of them in all four ways. */
  readonly inPairs?: ReadonlySet<string>;
}

type Said = Pick<Finding, "missing" | "does" | "why" | "change" | "lookAt" | "blood">;

const placed = ({ sites, inside }: Place) => {
  const [file = "", line = "0", column = "0"] = (sites[0] ?? "").split(":");

  return {
    layer: "sql",
    about: inside,
    file,
    line: Number(line),
    column: Number(column),
  } as const;
};

/** The statement of Blood with its own parameters: a value in the wrong place shows here. */
const bloodIn = ({ statement }: Held) =>
  statement === undefined
    ? null
    : `${statement.name} sends: ${statement.sql} -- with ${JSON.stringify(statement.values)}`;

/** `tenant_id = $2` with the values of the first request that came here. */
const conditionIn = ({ condition, values }: Probed) =>
  condition.text.replaceAll(/\$(\d+)/gu, (_, number) =>
    JSON.stringify(values[Number(number) - 1] ?? null),
  );

/** The condition whatever number its parameter has: `app = 'operations'` with the value where it is a word. */
const sameIn = ({ condition, values }: Probed): string =>
  condition.text.replaceAll(/\$(\d+)/gu, (_, number) => {
    const value = values[Number(number) - 1] ?? "";

    return /^[a-z_]+$/u.test(value) ? `'${value}'` : "$";
  });

const shown = ({ sent, request }: Held) =>
  `${request || "a request"} sends: ${sent.text} -- with ${JSON.stringify(sent.parameters)}`;

function whyVaries(unseen: number, isInPairs: boolean): string {
  if (unseen > 0) return `${unseen} more that the source can send came from no input.`;

  return isInPairs
    ? "Pairs, not all: every filter was on and off, and every two of them in all four ways."
    : "Nothing says that these are all texts there can be.";
}

const lineOf = (place: string) => place.slice(place.lastIndexOf(":") + 1);

export function reportOf({
  places,
  held,
  strayed,
  conditionsAt,
  isUnread,
  isOfSomebody,
  expectedAt,
  verify,
  skipped = {},
  inPairs = new Set(),
}: Checked): CaptureReport {
  const files = new Set(places.map(({ place }) => place.replace(/:\d+$/u, "")));
  const byPlace = new Map<Place, Held[]>(places.map((place) => [place, []]));
  const unplaced = new Set<string>();

  for (const one of held) {
    const { site } = one.sent;

    if (site === null || files.has(site.replace(/:\d+:\d+$/u, "")) === false) continue;
    const place = placeAt(places, site);

    if (place === undefined) unplaced.add(site);
    else byPlace.get(place)?.push(one);
  }

  const left = Object.entries(skipped)
    .map(([operation, count]) => `${operation} (${count})`)
    .join(", ");

  const findings: Finding[] = [];
  const unread: string[] = [];

  const reports = places.map((place): PlaceReport => {
    const own = byPlace.get(place) ?? [];
    const { texts, isClosed, provenAs } = expectedAt(place.place);
    const seen = new Set(own.map(({ sent }) => shapeOf(sent.text, sent.parameters).text));
    const asked = own.filter(({ statement }) => statement !== undefined);
    const different = asked.filter(({ difference }) => difference !== undefined);
    const withRows = own.filter(({ rows }) => rows > 0);
    const [first] = own;

    const add = (code: Code, kind: Exclude<Kind, "ask">, said: Said) => {
      findings.push({
        ...said,
        code,
        kind,
        ...placed(place),
        who: null,
        verify,
        needs: [],
      });
    };

    if (first === undefined)
      add("SQL_NOT_REACHED", "error", {
        missing: `a request that leads to line ${lineOf(place.place)}`,
        does: null,
        why: `No request came here, so nothing says that Blood does the same.${left === "" ? "" : ` These requests were skipped, and one of them may lead here: ${left}.`}`,
        change: `Add a request, and the rows that let \`${place.inside}\` get to this ${place.method}.`,
        lookAt: "Mostly a row that the query before it has to find, or a refusal before it.",
      });
    else {
      const unseen = texts.filter((text) => seen.has(text) === false);

      if (unseen.length > 0 || (texts.length === 0 ? seen.size > 1 : isClosed === false))
        add(
          "SQL_SHAPE_VARIES",
          inPairs.has(place.inside) && unseen.length === 0 ? "warning" : "error",
          {
            missing: unseen[0] ?? null,
            does: `${seen.size} texts were seen here. One is: ${first.sent.text}`,
            why: whyVaries(unseen.length, inPairs.has(place.inside)),
            change: "Add an input for each condition that the text depends on.",
            lookAt: "An empty list and a filter that is left out are forgotten most.",
          },
        );

      if (withRows.length === 0 && place.method !== "insert")
        add("SQL_NEVER_A_ROW", "warning", {
          missing: "a row that every condition and every join of it lets through",
          does: shown(first),
          why: "It found no row for any input, so an equal answer shows little.",
          change: "Add that row to the made-up rows.",
          lookAt: null,
        });

      if (asked.length === 0)
        add("SQL_MISSING", "error", {
          missing: first.without ?? "a statement of Blood",
          does: shown(first),
          why: "TypeScript sends it, and there is nothing of Blood to hold against it.",
          change: null,
          lookAt: "A function of the framework can do it: then nothing is missing.",
        });

      const found = asked.filter(({ rows }) => rows > 0);
      const [worst] = different;

      if (worst !== undefined) {
        const isEmpty = found.length > 0 && found.every(({ bloodRows }) => bloodRows === 0);

        add(isEmpty ? "SQL_ALWAYS_EMPTY" : "SQL_DIFFERS", "error", {
          missing: null,
          does: shown(isEmpty ? (found[0] ?? worst) : worst),
          blood: bloodIn(isEmpty ? (found[0] ?? worst) : worst),
          why: isEmpty
            ? `${worst.statement?.name} found no row in ${found.length} statements where TypeScript did.`
            : `${worst.statement?.name} is not the same in ${different.length} of ${asked.length}: ${worst.difference}.`,
          change: isEmpty
            ? "One of its joins or conditions is never true: take out what TypeScript does not have."
            : "Make it give the rows of this SQL for these parameters.",
          lookAt: isEmpty ? null : "Whether the handler already evens this out after the query.",
        });
      }
    }

    const read = [...seen].filter((shape) => isUnread(place.place, shape) === false);
    const probed = read.flatMap((shape) => conditionsAt(place.place, shape, "typescript"));

    if (read.length < seen.size) unread.push(place.place);

    for (const { condition, made, difference } of probed) {
      if (difference === undefined || first === undefined) continue;
      const { text } = condition;

      add("SQL_DIFFERS", "error", {
        missing: `\`${text}\` in the statement of Blood`,
        does: `${text}, in: ${first.sent.text}`,
        blood: bloodIn(first),
        why: `With a row where ${made} it is not the same: ${difference}. No request shows it.`,
        change: `Give the statement of Blood the condition \`${text}\`.`,
        lookAt: "A second request at the same moment gets past a check that stands before it.",
      });
    }

    // One condition stands in many texts of a place, and one input shows it in all of them.
    for (const same of Map.groupBy(probed, sameIn).values()) {
      const [one] = same;
      const unshown = same.filter(({ shownBy }) => shownBy === "nothing").length;

      if (one === undefined || unshown < same.length) continue;
      const { columns, kind } = one.condition;
      const isSerious = columns.some(({ table, name }) => isOfSomebody(table, name));

      add("SQL_CONDITION_UNPROVEN", isSerious ? "error" : "warning", {
        missing: `an input that shows that \`${sameIn(one)}\` matters, in ${unshown} of ${seen.size} texts`,
        does: conditionIn(one),
        why: "Without it every request finds and leaves the same rows, so a Blood that lacks it looks the same.",
        change:
          kind === "limit" || kind === "lock"
            ? "Add more rows that match than the limit, or a request that finds a row to lock."
            : `Add a row that agrees in all but this: ${columns.map(({ table, name }) => `${table}.${name}`).join(" or ") || sameIn(one)}.`,
        lookAt: null,
      });
    }

    for (const one of read.flatMap((shape) => conditionsAt(place.place, shape, "blood"))) {
      const { condition, made, difference, isForbidden } = one;

      // Where a key of the table already says so, nobody can lose a row by it.
      if (difference === undefined || first === undefined || isForbidden) continue;
      const { text } = condition;

      findings.push({
        ...placed(place),
        code: "SQL_ASKS_MORE",
        kind: "ask",
        verify,
        needs: [],
        missing: null,
        does: `It has no \`${text}\`: ${first.sent.text}`,
        blood: bloodIn(first),
        why: `Blood also demands \`${text}\`. With a row where ${made}: ${difference}. No request shows it.`,
        change: null,
        lookAt: "Whether such a row can be there at all, and whether TypeScript means to find it.",
        who: `whoever TypeScript gives a row where ${made}`,
      });
    }

    return {
      place: place.place,
      inside: place.inside,
      method: place.method,
      provenAs,
      times: own.length,
      shapes: seen.size,
      expected: texts.length,
      withRows: withRows.length,
      held: asked.length,
      differences: different.length,
      conditions: probed.length,
      byInput: probed.filter(({ shownBy }) => shownBy === "input").length,
      byMadeRow: probed.filter(({ shownBy }) => shownBy === "made row").length,
    };
  });

  return {
    places: reports,
    findings,
    unplaced: [...unplaced],
    asked: reports.map(({ place, inside, times, held: compared, differences }) => ({
      name: `${place} ${inside}`,
      isDone: compared > 0 && differences === 0,
      said: `${times} sent, ${compared} held against Blood, ${differences} different`,
    })),
    unchecked: [
      ...reports.flatMap(({ place, times }) =>
        times === 0 ? [`no request reached ${place}`] : [],
      ),
      ...strayed.map(
        ({ sent, recorded, replayed }) =>
          `sent again, ${sent.site ?? "a statement"} gave ${replayed}, and ${recorded} when it was written down`,
      ),
      ...unread.map((place) => `the conditions of ${place} could not be taken apart`),
      ...[...unplaced].map((site) => `the list of the source has no query at ${site}`),
    ],
  };
}
