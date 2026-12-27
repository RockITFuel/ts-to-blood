import { Schema } from "effect";

/** What `command.ts` and `load-command.ts` say to each other. */

export const Asked = Schema.fromJsonString(
  Schema.Struct({
    root: Schema.String,
    file: Schema.String,
    /** Empty for everything in the file. */
    name: Schema.String,
    packages: Schema.Array(Schema.String),
    leftOut: Schema.Array(Schema.String),
    /** What `returned-types.ts` wrote. */
    returned: Schema.String,
  }),
);

export const Returned = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      file: Schema.String,
      line: Schema.Int,
      column: Schema.Int,
      name: Schema.String,
      isStream: Schema.Boolean,
      wider: Schema.Array(
        Schema.Struct({
          file: Schema.String,
          line: Schema.Int,
          column: Schema.Int,
          keys: Schema.Array(Schema.String),
        }),
      ),
      schema: Schema.optionalKey(Schema.Json),
    }),
  ),
);

const Read = Schema.Struct({
  name: Schema.String,
  part: Schema.Literals(["schema", "input", "output"]),
  /** The name of the type in Blood; not there when it is refused, or holds nothing. */
  type: Schema.optionalKey(Schema.String),
  line: Schema.Int,
  column: Schema.Int,
  /** Places of an answer that need a line in the `meta` of oRPC. */
  marks: Schema.Array(Schema.Struct({ at: Schema.String, kind: Schema.String })),
  /** The fields that hold a moment: `items[].made`, and empty for the value itself. */
  dates: Schema.Array(Schema.String),
  /** What the transport of the framework does not do by itself yet. */
  transport: Schema.Array(Schema.String),
  wider: Schema.Array(
    Schema.Struct({
      file: Schema.String,
      line: Schema.Int,
      column: Schema.Int,
      keys: Schema.Array(Schema.String),
    }),
  ),
  problems: Schema.Array(
    Schema.Struct({ field: Schema.String, reason: Schema.String, detail: Schema.String }),
  ),
});

export type Read = typeof Read.Type;

export const Answer = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("read"),
      read: Schema.Array(Read),
      /** Every name in the file, for who asked for one that is not there. */
      names: Schema.Array(Schema.String),
      blood: Schema.String,
    }),
    Schema.Struct({
      kind: Schema.Literal("failed"),
      file: Schema.NullOr(Schema.String),
      message: Schema.String,
    }),
  ]),
);

export const ANSWER = "answer: ";
