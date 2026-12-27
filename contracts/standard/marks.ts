import { Predicate, type Schema } from "effect";
import { typesIn, type BloodType } from "../core/blood-type.ts";
import { isJsonList, isJsonObject } from "../core/json-value.ts";
import { MARK } from "./loss.ts";

/**
 * The places of an answer that need a mark: a line in the `meta` that oRPC sends beside the JSON, by
 * which the client makes a `Date` of a text again. The transport writes them, and the contract is
 * what knows where they are.
 */

export interface Mark {
  /** `items[].made`; `{key}` is any key of a record, and empty is the answer itself. */
  readonly at: string;
  readonly kind: string;
}

const SCHEMAS = ["anyOf", "prefixItems"] as const;

function* marksWithin(node: Schema.Json, at: string): Generator<Mark> {
  if (isJsonObject(node) === false) return;
  const kind = node[MARK];

  if (Predicate.isString(kind)) yield { at, kind };

  for (const word of SCHEMAS) {
    const all = node[word];

    if (all !== undefined && isJsonList(all))
      for (const [index, one] of all.entries())
        yield* marksWithin(one, word === "anyOf" ? at : `${at}[${index}]`);
  }

  yield* marksWithin(node["items"] ?? null, `${at}[]`);
  yield* marksWithin(node["additionalProperties"] ?? null, at === "" ? "{key}" : `${at}.{key}`);
  const properties = node["properties"];

  if (properties !== undefined && isJsonObject(properties))
    for (const [name, one] of Object.entries(properties))
      yield* marksWithin(one, at === "" ? name : `${at}.${name}`);
}

/** Each place once: two members of a union can have the same one. */
export const marksOf = (schema: Schema.Json): readonly Mark[] => [
  ...new Map([...marksWithin(schema, "")].map((one) => [`${one.kind} ${one.at}`, one])).values(),
];

/** The shared Blood `orpc` transport writes a mark for a date, and flags other marks for manual handling. */
const WRITTEN: ReadonlySet<string> = new Set(["date"]);

/** What a person has to see to before that transport can send this answer; empty when it can. */
export function transportHasTo(type: BloodType, marks: readonly Mark[]): readonly string[] {
  const missing = marks.flatMap(({ at, kind }) => {
    if (WRITTEN.has(kind)) return [];

    return [`write a mark \`${kind}\` at ${at === "" ? "the answer itself" : at}`];
  });

  const isUntagged = [...typesIn(type)].some(
    (one) =>
      one.kind === "named" &&
      one.type.kind === "choice" &&
      one.type.members.some((member) =>
        [...typesIn(member.type)].some(({ kind }) => kind === "instant"),
      ),
  );

  // It follows a union by the key that tells its members apart, and does not start without one.
  return isUntagged ? [...missing, "find the moments in a union without a tag"] : missing;
}
