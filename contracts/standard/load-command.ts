import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import type { Planned } from "../core/planned.ts";
import { printTypes, typeText } from "../core/print-types.ts";
import {
  fileThatFailed,
  schemasIn,
  standInForPackages,
  standInWithin,
  type FoundSchema,
} from "./load.ts";
import { ANSWER, Answer, Asked, Returned, type Read } from "./load-form.ts";
import { datesIn } from "./dates.ts";
import { marksOf, transportHasTo } from "./marks.ts";
import { NameRegistry, pascal, snake } from "./names.ts";
import { withOwnRules } from "./own-rules.ts";
import { StandardReader } from "./reader.ts";
import { readStandard } from "./standard-schema.ts";
import { ZOD } from "./zod.ts";

/**
 * One try to load a file and read its schemas, in a process of its own without the settings of who
 * asks. `command.ts` starts it, and starts it again without a file that could not run.
 */

const tell = (answer: (typeof Answer)["Type"]) =>
  console.log(`${ANSWER}${Schema.encodeSync(Answer)(answer)}`);

const { root, file, name, packages, leftOut, returned } = Schema.decodeUnknownSync(Asked)(
  process.argv[2],
);

const path = join(root, file);

/** Where a name is declared; the top of the file when the text does not say it. */
function placeOf(text: string, of: string) {
  const last = of.split(".").at(-1) ?? of;
  const at = new RegExp(String.raw`(?:\b(?:const|let)\s+|^\s*)${RegExp.escape(last)}\s*[=:]`, "mu");
  const found = at.exec(text);

  if (found === null) return { line: 1, column: 1 };
  const before = text.slice(0, found.index + found[0].indexOf(last)).split("\n");

  return { line: before.length, column: (before.at(-1) ?? "").length + 1 };
}

function readSchema({ name: own, isInput, schema }: FoundSchema, names: NameRegistry): Planned {
  const inside = standInWithin(schema);

  if (inside !== undefined)
    return {
      type: undefined,
      problems: [
        {
          field: "",
          reason: "a value that was not loaded",
          detail: `it holds something of ${inside}: give that with --load`,
        },
      ],
    };

  const place = `${pascal(own.replaceAll(".", "-"))}${isInput ? "Input" : ""}`;

  return readStandard(schema, "input", { place, names, adapters: [ZOD] });
}

const isAsked = (own: string) => name === "" || own === name;

/** Bun gives what is wrong in a file beside the error, not in it. */
function messageOf<Thrown>(error: Thrown): string {
  const all = error instanceof AggregateError ? error.errors.slice(0, 5) : [error];

  return all.map((one) => (one instanceof Error ? one.message : String(one))).join("; ");
}

interface PlannedPart {
  readonly name: string;
  readonly part: Read["part"];
  readonly line: number;
  readonly column: number;
  readonly planned: Planned;
  readonly marks: Read["marks"];
  readonly wider: Read["wider"];
}

function readOf({ planned: { type, problems }, ...one }: PlannedPart): Read {
  const transport = type === undefined ? [] : transportHasTo(type, one.marks);
  const dates = type === undefined ? [] : [...new Set(datesIn(type))];
  const all = { ...one, problems, transport, dates };

  return type === undefined ? all : { ...all, type: typeText(type) };
}

async function load(): Promise<void> {
  standInForPackages({ root, packages, leftOut: new Set(leftOut) });

  const loaded: object = await import(path);
  const text = readFileSync(path, "utf8");
  const found = [...schemasIn(loaded)];

  const handlers = Schema.decodeUnknownSync(Returned)(readFileSync(returned, "utf8")).filter(
    (one) => one.file === file,
  );

  const names = new NameRegistry();

  const inputs = found.flatMap((one): readonly PlannedPart[] => {
    if (isAsked(one.name) === false) return [];
    const { line, column } = placeOf(text, one.name);
    const part = one.isInput ? "input" : "schema";

    const planned = readSchema(one, names);

    return [{ name: one.name, part, line, column, planned, marks: [], wider: [] }];
  });

  const outputs = handlers.flatMap(
    ({ name: own, line, column, schema, wider }): readonly PlannedPart[] => {
      if (isAsked(own) === false) return [];
      const place = `${pascal(own.replaceAll(".", "-"))}Output`;

      const planned =
        schema === undefined
          ? { type: undefined, problems: [] }
          : new StandardReader(schema, "output", names).read(place);

      const marks = schema === undefined ? [] : marksOf(schema);

      return [{ name: own, part: "output", line, column, planned, marks, wider }];
    },
  );

  const all = [...inputs, ...outputs];
  const types = all.flatMap(({ planned }) => (planned.type === undefined ? [] : [planned.type]));
  const namespace = snake(file.replace(/^.*\//u, "").replace(/\.tsx?$/u, "")) || "contract";
  const printed = printTypes(namespace, types);

  tell({
    kind: "read",
    read: all.map(readOf),
    names: [...new Set([...found, ...handlers].map((one) => one.name))].toSorted(),
    blood:
      types.length === 0
        ? ""
        : withOwnRules(
            [`namespace ${namespace}`, printed.types, printed.codecs, printed.patterns]
              .filter((part) => part !== "")
              .join("\n\n"),
          ),
  });
}

try {
  await load();
} catch (error) {
  const failed = fileThatFailed();

  tell({
    kind: "failed",
    file: failed ?? null,
    message: messageOf(error),
  });
}
