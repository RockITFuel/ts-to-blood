import { Option, Schema } from "effect";
import type { Loss } from "./loss.ts";

const readLosses = Schema.decodeUnknownOption(
  Schema.Array(Schema.Struct({ code: Schema.String, does: Schema.String })),
);

/** The losses of a node. A value under `NOT_SAID` that is no list of losses is a loss itself. */
export const lossesOf = (written: Schema.Json | undefined): readonly Loss[] =>
  written === undefined
    ? []
    : Option.getOrElse(readLosses(written), () => [
        { code: "unreadable-loss", does: JSON.stringify(written) },
      ]);
