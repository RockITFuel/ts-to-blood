import { Predicate, type Schema } from "effect";
import { float, quoted } from "../core/blood-text.ts";
import type { Condition } from "../core/blood-type.ts";
import { pascal } from "./names.ts";

/**
 * Conditions of Blood's wire rules that hold for any schema library. Each is there twice: as Blood,
 * and as the same question in JavaScript.
 */

const onText = (text: (value: string) => string, holds: (value: string) => boolean): Condition => ({
  kind: "blood",
  blood: text,
  refines: false,
  holds: (value) => Predicate.isString(value) && holds(value),
});

const onNumber = (
  text: (value: string) => string,
  holds: (value: number) => boolean,
): Condition => ({
  kind: "blood",
  blood: text,
  refines: false,
  holds: (value) => Predicate.isNumber(value) && holds(value),
});

const onList = (text: (value: string) => string, holds: (count: number) => boolean): Condition => ({
  kind: "blood",
  blood: text,
  refines: false,
  holds: (value) => Array.isArray(value) && holds(value.length),
});

export const isExactly = (text: string) =>
  onText(
    (value) => `${value} == ${quoted(text)}`,
    (value) => value === text,
  );

/** `literals` as Blood writes them; `values` are the same ones as JSON. */
export const isOneOf = (
  literals: readonly string[],
  values?: readonly Schema.Json[],
): Condition => ({
  kind: "blood",
  refines: false,
  blood: (value) =>
    literals.length === 1
      ? `${value} == ${literals[0]}`
      : `(${literals.map((literal) => `${value} == ${literal}`).join(" || ")})`,
  holds: values === undefined ? undefined : (value) => values.includes(value),
});

export const startsWith = (text: string) =>
  onText(
    (value) => `${value}.starts_with(${quoted(text)})`,
    (value) => value.startsWith(text),
  );

const KIND_WORDS = { text: "Text", number: "Number" } as const;

/** `TextUpTo200`, `NumberWholeFrom1To5`: a rule of bounds alone says what it is. */
export const boundsName = (kind: "text" | "number", labels: string) =>
  labels === "Identifier"
    ? labels
    : `${KIND_WORDS[kind]}${pascal(labels.replaceAll("-", "Minus").replaceAll(".", "Point"))}`;

const characters = (text: string) => Array.from(text).length;

/**
 * A length in JSON Schema counts characters, and so does Zod. A library that counts UTF-16 units, as
 * `length` in JavaScript does, says something else in its JSON Schema than it does itself.
 */
export const minCharacters = (least: number) =>
  onText(
    (value) => `wire.min_chars(${value}, ${least})`,
    (value) => characters(value) >= least,
  );

export const maxCharacters = (most: number) =>
  onText(
    (value) => `wire.max_chars(${value}, ${most})`,
    (value) => characters(value) <= most,
  );

export const minItems = (least: number) =>
  onList(
    (value) => `${value}.len() >= ${least}`,
    (count) => count >= least,
  );

export const maxItems = (most: number) =>
  onList(
    (value) => `${value}.len() <= ${most}`,
    (count) => count <= most,
  );

export const hasItems = (exactly: number) =>
  onList(
    (value) => `${value}.len() == ${exactly}`,
    (count) => count === exactly,
  );

export const minimum = (bound: number) =>
  onNumber(
    (value) => `${value} >= ${float(bound)}`,
    (value) => value >= bound,
  );

export const maximum = (bound: number) =>
  onNumber(
    (value) => `${value} <= ${float(bound)}`,
    (value) => value <= bound,
  );

export const above = (bound: number) =>
  onNumber(
    (value) => `${value} > ${float(bound)}`,
    (value) => value > bound,
  );

export const below = (bound: number) =>
  onNumber(
    (value) => `${value} < ${float(bound)}`,
    (value) => value < bound,
  );

/** Between -(2^53 - 1) and 2^53 - 1, as `Number.isSafeInteger` asks. */
export const isWhole = onNumber((value) => `wire.is_integer(${value})`, Number.isSafeInteger);

export const isMultipleOf = (divisor: number) =>
  onNumber(
    (value) => `wire.is_multiple(${value}, ${divisor})`,
    (value) => Number.isSafeInteger(value) && value % divisor === 0,
  );
