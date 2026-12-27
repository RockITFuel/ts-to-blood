import { Predicate, Schema } from "effect";

/** JSON texts as values, and what kind of JSON a value is. */

export const readJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

export const isJsonList = (value: Schema.Json): value is Schema.JsonArray => Array.isArray(value);

export const isJsonObject = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value) && isJsonList(value) === false;
