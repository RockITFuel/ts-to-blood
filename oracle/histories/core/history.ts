import { Predicate } from "effect";

/**
 * What a history is, for any app: actions of people, one after the other, as plain data. So it can be kept in a file, made
 * smaller, and run again. Nothing here knows an app, a tenant, or a specific domain.
 */

export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };

export type Input = { readonly [key: string]: Json };

export interface Step {
  readonly operation: string;
  /** Who asks, by the name that the app gives them. */
  readonly as: string;
  readonly input: Input;
  /** Sent at the same moment as the step before it. */
  readonly isTogether?: boolean;
}

export type History = readonly Step[];

/**
 * A value that an earlier step made, such as the id of what was started. Each backend makes its own, so a history names the
 * place and never the value. `back` counts from the last one. When no such step went well, `otherwise` is sent: a history from
 * which steps were taken out can still be run.
 */
export type Made = {
  readonly $made: string;
  readonly at: string;
  readonly back: number;
  readonly otherwise: string;
};

export const isList = (value: Json | undefined): value is readonly Json[] => Array.isArray(value);

export const isObject = (value: Json | undefined): value is Input =>
  Predicate.isObjectOrArray(value) && isList(value) === false;

export const made = (
  operation: string,
  at: string,
  back = 0,
  otherwise = "nothing-made",
): Made => ({
  $made: operation,
  at,
  back,
  otherwise,
});

const stepInto = (value: Json | undefined, key: string): Json | undefined => {
  if (isList(value)) return value[Number(key)];

  return isObject(value) ? value[key] : undefined;
};

/** What a backend answered to an earlier step, as far as a later step can point at it. */
export interface Answered {
  readonly operation: string;
  readonly isDone: boolean;
  readonly body: Json;
}

/** The input as it is sent to one backend, with its own values in the places of `$made`. */
export function filled(value: Json, before: readonly Answered[]): Json {
  if (isList(value)) return value.map((item) => filled(item, before));

  if (isObject(value) === false) return value;

  const { $made: operation, at, back, otherwise } = value;

  if (Predicate.isString(operation) === false || Predicate.isString(at) === false)
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, filled(item, before)]),
    );

  const done = before.filter((one) => one.isDone && one.operation === operation);
  const from = done.at(-1 - (Predicate.isNumber(back) ? back : 0));

  const found = at
    .split("/")
    .filter((key) => key !== "")
    .reduce(stepInto, from?.body);

  return found ?? otherwise ?? null;
}

/** One text per value: the order of the keys of an object says nothing. */
export function canonical(value: Json | undefined): string {
  if (value === undefined) return "nothing";

  if (isList(value)) return `[${value.map(canonical).join(",")}]`;

  if (isObject(value))
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;

  return JSON.stringify(value);
}
