import { Predicate, Schema } from "effect";
import type {
  $ZodCheck,
  $ZodType,
  $ZodTypes,
  JSONSchema,
  JSONSchemaGeneratorParams,
} from "zod/v4/core";
import { NOT_SAID, type Loss } from "./loss.ts";
import { lossesOf } from "./not-said.ts";
import { readJsonSchema, type Adapter } from "./standard-schema.ts";

/**
 * What Zod 4 leaves out of its JSON Schema. It lists and translates nothing: what stands in the
 * JSON Schema already gets no word here. A form or a check that is not known here is a loss too.
 */

type Override = NonNullable<JSONSchemaGeneratorParams["override"]>;

type Definition = $ZodTypes["_zod"]["def"];

/** Of a schema inside another: Zod does not say there which one it is. */
type FormDefinition = $ZodType["_zod"]["def"];

type CheckDefinition = $ZodCheck["_zod"]["def"];

/** Forms of which the JSON Schema says all. */
const WHOLE: ReadonlySet<Definition["type"]> = new Set<Definition["type"]>([
  "any",
  "array",
  "boolean",
  "enum",
  "intersection",
  "lazy",
  "literal",
  "never",
  "nonoptional",
  "null",
  "nullable",
  "number",
  "object",
  "optional",
  "readonly",
  "record",
  "string",
  "template_literal",
  "tuple",
  "union",
  "unknown",
]);

const WHOLE_CHECKS: ReadonlySet<string> = new Set([
  "greater_than",
  "length_equals",
  "less_than",
  "max_length",
  "min_length",
  "multiple_of",
  "number_format",
]);

/** Formats that Zod asks with code of its own beside their pattern. */
const FORMATS_BY_CODE: ReadonlySet<string> = new Set([
  "base64",
  "base64url",
  "cidrv6",
  "ipv6",
  "jwt",
  "url",
]);

/** The code of a function that a definition holds under `name`. */
function codeAt(
  def: Definition | FormDefinition | CheckDefinition,
  name: "fn" | "tx" | "transform" | "catchValue",
) {
  const code = Predicate.hasProperty(def, name) ? def[name] : undefined;

  return Predicate.isFunction(code) ? String(code).replaceAll(/\s+/gu, " ") : "a function";
}

/** The patterns that the JSON Schema has; Zod rewrites some of its own so that they need no flag. */
const patternsIn = ({ pattern, allOf }: JSONSchema.BaseSchema): readonly (string | undefined)[] => [
  pattern,
  ...(allOf ?? []).map((one) => one.pattern),
];

function formatLosses(
  def: Definition | CheckDefinition,
  json: JSONSchema.BaseSchema,
): readonly Loss[] {
  if (Predicate.hasProperty(def, "fn"))
    return [{ code: "check-by-function", does: codeAt(def, "fn") }];

  const format = Predicate.hasProperty(def, "format") ? String(def.format) : "no format";
  const pattern = Predicate.hasProperty(def, "pattern") ? def.pattern : undefined;

  if (FORMATS_BY_CODE.has(format))
    return [{ code: "format-by-code", does: `Zod's own check of ${format}` }];

  return pattern instanceof RegExp &&
    pattern.flags !== "" &&
    patternsIn(json).includes(pattern.source)
    ? [{ code: "pattern-flags", does: String(pattern) }]
    : [];
}

function checkLosses(def: CheckDefinition, json: JSONSchema.BaseSchema): readonly Loss[] {
  if (def.check === "custom") return [{ code: "check-by-function", does: codeAt(def, "fn") }];

  if (def.check === "overwrite") return [{ code: "value-changed", does: codeAt(def, "tx") }];

  if (def.check === "string_format") return formatLosses(def, json);

  return WHOLE_CHECKS.has(def.check)
    ? []
    : [{ code: "unknown-check", does: `Zod's check ${def.check}` }];
}

/** A default that is made anew each time (an id, the time) is no constant. */
const isConstant = (def: { readonly defaultValue: unknown }) =>
  JSON.stringify(def.defaultValue) === JSON.stringify(def.defaultValue);

function formLosses(def: Definition): readonly Loss[] {
  if (def.type === "pipe") {
    const { _zod: first } = def.in;
    const { _zod: next } = def.out;

    if (first.def.type === "transform")
      return [{ code: "changed-before", does: codeAt(first.def, "transform") }];

    if (next.def.type === "transform")
      return [{ code: "transform", does: codeAt(next.def, "transform") }];

    return [
      def.transform === undefined
        ? { code: "second-schema", does: `reads the value again as ${next.def.type}` }
        : { code: "transform", does: codeAt(def, "transform") },
    ];
  }

  if (def.type === "default")
    return isConstant(def)
      ? []
      : [{ code: "default-made-anew", does: "gives another default each time" }];

  if (def.type === "catch")
    return [{ code: "catch", does: `takes every value, and gives ${codeAt(def, "catchValue")}` }];

  // Zod takes nothing then, and its JSON Schema takes every text.
  if (def.type === "enum" && Object.keys(def.entries).length === 0)
    return [{ code: "unknown-form", does: "Zod's enum without a value: it refuses everything" }];

  if (def.type === "date") return [{ code: "date", does: "asks a Date, which JSON has not" }];

  if ("coerce" in def && def.coerce === true)
    return [{ code: "coerce", does: `makes a ${def.type} of any value` }];

  // A `z.custom` is a check at once, and told as one.
  return WHOLE.has(def.type) || def.type === "custom"
    ? []
    : [{ code: "unknown-form", does: `Zod's ${def.type}` }];
}

const readNoted = Schema.decodeUnknownSync(Schema.UndefinedOr(Schema.Json));

/** Zod calls it for every schema, after what a schema took over from the one it was made of. */
const noteLosses: Override = ({ zodSchema, jsonSchema }) => {
  const {
    _zod: { def },
  } = zodSchema;

  const own = "check" in def ? checkLosses(def, jsonSchema) : [];

  const all = [
    ...lossesOf(readNoted(jsonSchema[NOT_SAID])),
    ...formLosses(def),
    ...own,
    ...(def.checks ?? []).flatMap(({ _zod: check }) => checkLosses(check.def, jsonSchema)),
  ];

  const once = new Map(all.map((loss) => [`${loss.code} ${loss.does}`, loss]));

  if (once.size > 0) jsonSchema[NOT_SAID] = [...once.values()];
};

export const ZOD: Adapter = {
  vendor: "zod",
  describe: (schema, side) =>
    readJsonSchema(
      schema["~standard"].jsonSchema[side]({
        target: "draft-2020-12",
        // Without `any` the whole schema throws on a form that JSON Schema has no word for.
        libraryOptions: { unrepresentable: "any", override: noteLosses },
      }),
    ),
};
