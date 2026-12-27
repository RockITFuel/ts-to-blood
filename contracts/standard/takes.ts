import { Predicate, type Schema } from "effect";
import type { BloodType, Condition, NamedType } from "../core/blood-type.ts";
import { isJsonList, isJsonObject } from "../core/json-value.ts";
import { matchesTable } from "../core/pattern-table.ts";

type Json = Schema.Json;

/** What Blood reads from a JSON value: `undefined` when it refuses it. */
export type Read = { readonly value: Json } | undefined;

/** What `wire.instant` takes, but for days that do not exist: a server sends none. */
const MOMENT_TEXT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/u;

const taken = (value: Json): Read => ({ value });

const when = (isTaken: boolean, value: Json): Read => (isTaken ? taken(value) : undefined);

function isMet(condition: Condition, value: Json): boolean {
  if (condition.kind === "any")
    return condition.of.some((all) => all.every((one) => isMet(one, value)));

  if (condition.kind === "pattern")
    return Predicate.isString(value) && matchesTable(condition.pattern.table, value);

  if (condition.holds === undefined)
    throw new Error(`${condition.blood("value")} is not there in JavaScript`);

  return condition.holds(value);
}

function readNamed(type: NamedType, value: Json): Read {
  if (type.kind === "literals")
    return when(
      type.literals.some(({ text }) => text === value),
      value,
    );

  if (type.kind === "choice") {
    for (const member of type.members) {
      const read = readAs(member.type, value);

      if (read !== undefined) return read;
    }

    return undefined;
  }

  if (isJsonObject(value) === false) return undefined;

  if (type.kind === "union") {
    const member = type.members.find(({ tags }) => tags.some((tag) => tag === value[type.tag]));

    return member === undefined ? undefined : readAs(member.type, value);
  }

  const known = new Set(type.fields.map(({ name }) => name));

  const result: Record<string, Json> =
    type.rest === undefined
      ? {}
      : Object.fromEntries(Object.entries(value).filter(([name]) => known.has(name) === false));

  for (const { name, type: own, default: given } of type.fields) {
    const found = Object.hasOwn(value, name) ? value[name] : undefined;

    if (found === undefined) {
      if (given !== undefined) result[name] = JSON.parse(given);
      else if (own.kind !== "optional" && own.kind !== "never") return undefined;
      continue;
    }

    const read = readAs(own.kind === "optional" ? own.item : own, found);

    if (read === undefined) return undefined;
    result[name] = read.value;
  }

  return taken(result);
}

/**
 * Reads a value as the Blood of a type does, without a Blood program: to hold a type against the
 * decoder it was made from, in milliseconds. `conformance.ts` does the same with the compiled Blood.
 */
export function readAs(type: BloodType, value: Json): Read {
  switch (type.kind) {
    case "json":
      return taken(value);
    case "text":
      return when(Predicate.isString(value), value);
    case "number":
      return when(Predicate.isNumber(value), value);
    case "instant":
      return when(Predicate.isString(value) && MOMENT_TEXT.test(value), value);
    case "flag":
      return when(Predicate.isBoolean(value), value);
    case "empty":
      return isJsonObject(value) ? taken({}) : undefined;
    case "never":
      return undefined;
    case "nullable":
      return value === null ? taken(null) : readAs(type.item, value);
    case "optional":
      return readAs(type.item, value);
    case "checked": {
      const read = readAs(type.rule.base, value);

      return read !== undefined && type.rule.conditions.every((one) => isMet(one, read.value))
        ? read
        : undefined;
    }

    case "list": {
      if (isJsonList(value) === false) return undefined;
      const items = value.map((item) => readAs(type.item, item));

      return items.every((item) => item !== undefined)
        ? taken(items.map((item) => item.value))
        : undefined;
    }

    case "record": {
      if (isJsonObject(value) === false) return undefined;

      const entries = Object.entries(value).map(
        ([key, own]) => [key, readAs(type.item, own)] as const,
      );

      return entries.some(([, read]) => read === undefined)
        ? undefined
        : taken(Object.fromEntries(entries.map(([key, read]) => [key, read?.value ?? null])));
    }

    case "named":
      return readNamed(type.type, value);
    default:
      throw new Error(`${type.kind} is no type of a standard schema`);
  }
}
