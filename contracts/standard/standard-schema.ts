import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec";
import { Schema } from "effect";
import type { Planned } from "../core/planned.ts";
import { refuse } from "../core/planned.ts";
import type { NameRegistry } from "./names.ts";
import { StandardReader } from "./reader.ts";

export type Side = "input" | "output";

/** Standard Schema with Standard JSON Schema (https://standardschema.dev). */
export interface StandardSchema {
  readonly "~standard": StandardSchemaV1.Props & StandardJSONSchemaV1.Props;
}

/** What is known of one library: its JSON Schema with everything that JSON Schema leaves out beside it. */
export interface Adapter {
  readonly vendor: string;
  readonly describe: (schema: StandardSchema, side: Side) => Schema.Json;
}

/** A JSON Schema as the JSON that it is. */
export const readJsonSchema = Schema.decodeUnknownSync(Schema.Json);

/**
 * A schema of any library as a Blood type. A library without an adapter is refused: its JSON Schema
 * can be right, and nobody knows what is not in it.
 */
export function readStandard(
  schema: StandardSchema,
  side: Side,
  {
    place,
    names,
    adapters,
  }: {
    readonly place: string;
    readonly names: NameRegistry;
    readonly adapters: readonly Adapter[];
  },
): Planned {
  const { vendor } = schema["~standard"];
  const adapter = adapters.find((one) => one.vendor === vendor);

  return adapter === undefined
    ? refuse("a schema library without an adapter", vendor)
    : new StandardReader(adapter.describe(schema, side), side, names).read(place);
}
