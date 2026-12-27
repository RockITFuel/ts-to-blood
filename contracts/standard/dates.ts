import type { BloodType } from "../core/blood-type.ts";

/**
 * Where a type holds a moment, by the keys of the JSON: `items[].made`, `{key}` for any key of a record, and empty for the
 * value itself. A port has to read and write each of these as a moment, also where the JSON shows a text.
 */
export function* datesIn(type: BloodType, at = "", seen = new Set<string>()): Generator<string> {
  if (type.kind === "instant" || type.kind === "zoned") yield at;
  else if (type.kind === "list") yield* datesIn(type.item, `${at}[]`, seen);
  else if (type.kind === "nullable" || type.kind === "optional")
    yield* datesIn(type.item, at, seen);
  else if (type.kind === "record")
    yield* datesIn(type.item, at === "" ? "{key}" : `${at}.{key}`, seen);
  else if (type.kind === "checked") yield* datesIn(type.rule.base, at, seen);
  else if (type.kind === "named") {
    const { type: named } = type;

    // A type that holds itself is walked once on the way down.
    if (seen.has(named.name)) return;
    const below = new Set([...seen, named.name]);

    if (named.kind === "struct")
      for (const field of named.fields)
        yield* datesIn(field.type, at === "" ? field.name : `${at}.${field.name}`, below);
    else if (named.kind === "union" || named.kind === "choice")
      for (const member of named.members) yield* datesIn(member.type, at, below);
  }
}
