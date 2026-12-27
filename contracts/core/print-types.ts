import {
  conditionText,
  isRefined,
  patternsOf,
  typesIn,
  type BloodType,
  type Field,
  type NamedType,
  type Pattern,
  type Rule,
} from "./blood-type.ts";
import { quoted } from "./blood-text.ts";
import { identifier, snake } from "../standard/names.ts";

/** Prints planned types as plain Blood (`std` + `wire` from `blood-libs`). */

const GENERIC = { list: "Vec", nullable: "wire.Nullable", optional: "wire.Optional" } as const;

const PLAIN = {
  text: "str",
  number: "f64",
  flag: "bool",
  instant: "wire.Instant",
  json: "std.json.Value",
  empty: "wire.Empty",
  trimmed: "wire.Trimmed",
  zoned: "wire.Zoned",
  never: "wire.Never",
} as const;

/** The type where it is used. `isField`: a struct holds it directly, so a text rule can be refined. */
export function typeText(type: BloodType, isField = false): string {
  if (type.kind === "named") return type.type.name;

  if (type.kind === "record")
    return type.keys === undefined
      ? `Map<str, ${typeText(type.item)}>`
      : `wire.Keyed<${typeText(type.item)}, ${type.keys.name}Rule>`;

  if (type.kind === "checked")
    return isField && isRefined(type.rule)
      ? type.rule.name
      : `wire.Checked<${typeText(type.rule.base)}, ${type.rule.name}Rule>`;

  if ("item" in type) return `${GENERIC[type.kind]}<${typeText(type.item)}>`;

  return PLAIN[type.kind];
}

const conditionOf = (rule: Rule, value: string) =>
  conditionText(rule.conditions, value, ({ name }) => `is_${snake(name)}(${value})`);

function patternSource(namespace: string, { name, source, flags, table }: Pattern) {
  const constant = snake(name).toUpperCase();

  const array = (type: string, suffix: string, values: readonly (number | boolean)[]) =>
    `priv const ${constant}_${suffix}: [${type}; ${values.length}] = [${values.join(", ")}]`;

  return `/// The pattern /${source.replaceAll("\n", String.raw`\n`)}/${flags}.
pub fn is_${snake(name)}(text: str) -> bool { wire.matches(text, ${namespace}.${constant}_STARTS, ${namespace}.${constant}_NEXT, ${namespace}.${constant}_ACCEPTING, ${table.byUnit}) }
${array("u32", "STARTS", table.starts)}
${array("u16", "NEXT", table.next)}
${array("bool", "ACCEPTING", table.accepting)}`;
}

const refinedSource = (rule: Rule) =>
  `pub type ${rule.name} = str where ${conditionOf(rule, "self")}`;

const checkedSource = (rule: Rule) => {
  const base = typeText(rule.base);
  const value = rule.base.kind === "trimmed" ? "value.text()" : "value";

  return `pub struct ${rule.name}Rule {}
impl wire.Rule<${base}> for ${rule.name}Rule {
    fn holds(value: ${base}) -> bool { ${conditionOf(rule, value)} }
    fn name() -> str { "${rule.name}" }
}`;
};

const fieldSource = ({ name, member, type }: Field) =>
  `${name === member ? "" : `    /// The key ${name}.\n`}    pub ${identifier(member)}: ${typeText(type, true)},`;

/** A `wire.Checked` or `wire.Keyed` in the type, outside another type with a codec of its own. */
const holdsChecked = (type: BloodType): boolean =>
  type.kind === "checked" ||
  (type.kind === "record" && type.keys !== undefined) ||
  ("item" in type && holdsChecked(type.item));

/**
 * `@derive(std.Json)` cannot leave a key out, and does not find the codec of a `wire.Checked`,
 * whose rule is a generic trait. A struct with either reads and writes itself.
 */
const hasOwnCodec = (type: NamedType) =>
  type.kind !== "struct" ||
  type.rest !== undefined ||
  type.fields.some(
    ({ name, member, type: field, default: value }) =>
      name !== member ||
      value !== undefined ||
      field.kind === "optional" ||
      (holdsChecked(field) && (field.kind === "checked" && isRefined(field.rule)) === false),
  );

function declarationSource(type: NamedType) {
  const derives = [
    ...(hasOwnCodec(type) ? [] : ["std.Json"]),
    ...(type.kind === "literals" ? ["Copy", "Eq", "Show"] : []),
  ];

  const header = derives.length === 0 ? "" : `@derive(${derives.join(", ")})\n`;

  if (type.kind === "struct")
    return `${header}pub struct ${type.name} {\n${[
      ...type.fields.map(fieldSource),
      ...(type.rest === undefined
        ? []
        : ["    /// Every other key.", `    pub ${type.rest}: Map<str, std.json.Value>,`]),
    ].join("\n")}\n}`;

  if (type.kind === "literals")
    return `${header}pub enum ${type.name} { ${type.literals.map(({ variant }) => identifier(variant)).join(", ")} }`;

  return `/// ${type.kind === "union" ? `Told apart by the key ${type.tag}.` : "The first of these that takes the value."}
${header}pub enum ${type.name} {
${type.members.map((member) => `    ${member.variant} { value: ${typeText(member.type)} },`).join("\n")}
}`;
}

/** What every codec written here has in common. */
const codec = (name: string, write: string, read: string) => `impl std.Json for ${name} {
    fn to_json(x: Self, mut out: [u8], mut at: u64) {
${write}
    }
    fn from_json(bytes: [u8], mut at: u64) -> Self fails { std.json.Bad } { std.Json.from_json_at<${name}>(bytes, mut at, 0)? }
    fn from_json_at(bytes: [u8], mut at: u64, depth: u64) -> Self fails { std.json.Bad } {
${read}
    }
    fn absent() -> Self fails { std.json.Bad } { fail wire.missing("${name}") }
}`;

/** What the codec of a struct does for one member. */
function memberSource(field: Field) {
  const { name, member, type } = field;
  const key = quoted(name);
  const local = `${member}_value`;
  const optional = type.kind === "optional";
  const rule = type.kind === "checked" && isRefined(type.rule) ? type.rule : undefined;
  const value = rule === undefined ? typeText(optional ? type.item : type) : "str";
  const read = `wire.member<${value}>(bytes, mut at, depth, ${key}, ${local} is .Some(_))?`;
  const required = `wire.required<${value}>(move ${local}, ${key})?`;

  const check =
    rule === undefined
      ? `${local} = .Some(${read})`
      : `let text = ${read}; if !(${conditionOf(rule, "text")}) { fail wire.unexpected_in(at, "${rule.name}", ${key}) }; ${local} = .Some(text)`;

  const present =
    field.default === undefined
      ? required
      : `wire.or_default<${value}>(move ${local}, ${quoted(field.default)})?`;

  const build = rule === undefined ? present : `${rule.name}(${present})`;

  return {
    write: `${optional ? "wire.put_optional" : "wire.put_member"}<${value}>(mut out, mut at, mut first, ${key}, x.${identifier(member)})`,
    slot: `let ${local}: Option<${value}> = .None`,
    read: `${key} => { ${check} }`,
    build: `${identifier(member)}: ${optional ? `wire.Optional { value: ${local} }` : build}`,
  };
}

const indented = (depth: number, lines: readonly string[]) =>
  lines.map((line) => `${"    ".repeat(depth)}${line}`);

function structCodec(type: NamedType & { readonly kind: "struct" }) {
  const members = type.fields.map(memberSource);
  const { rest } = type;

  return codec(
    type.name,
    indented(2, [
      "let first = true",
      ...members.map(({ write }) => write),
      ...(rest === undefined ? [] : [`wire.put_rest(mut out, mut at, mut first, x.${rest})`]),
      "wire.put_end(mut out, mut at, first)",
    ]).join("\n"),
    [
      ...indented(2, [
        ...members.map(({ slot }) => slot),
        ...(rest === undefined ? [] : [`let ${rest} = Map.new<str, std.json.Value>()`]),
        `let members = wire.open(bytes, mut at, depth, "${type.name}")?`,
        "while members.next(bytes, mut at)? is .Some(key) {",
      ]),
      "            match key {",
      ...indented(4, [
        ...members.map(({ read }) => read),
        rest === undefined
          ? "_ => std.json.skip_value_at(bytes, mut at, depth + 1)?"
          : `_ => wire.read_rest(mut ${rest}, key, bytes, mut at, depth)?`,
      ]),
      ...indented(3, ["}"]),
      ...indented(2, [
        "}",
        `${type.name} { ${[...members.map(({ build }) => build), ...(rest === undefined ? [] : [rest])].join(", ")} }`,
      ]),
    ].join("\n"),
  );
}

function literalsCodec(type: NamedType & { readonly kind: "literals" }) {
  const { name, literals } = type;

  return `pub fn ${name}.from_wire(text: str) -> Option<${name}> {
    match text {
${literals.map(({ text, variant }) => `        ${quoted(text)} => .Some(.${identifier(variant)}),`).join("\n")}
        _ => .None
    }
}
pub fn ${name}.to_wire(value: ${name}) -> str {
    match value {
${literals.map(({ text, variant }) => `        .${identifier(variant)} => ${quoted(text)},`).join("\n")}
    }
}
${codec(
  name,
  "        std.json.put_str(mut out, mut at, x.to_wire())",
  `        let start = at
        ${name}.from_wire(std.Json.from_json_at<str>(bytes, mut at, depth)?) ?? fail wire.unexpected(start, "${name}")`,
)}`;
}

const writeMember = (members: readonly { readonly variant: string; readonly type: BloodType }[]) =>
  [
    "        match x {",
    ...members.map(
      (member) =>
        `            .${member.variant} { value } => std.Json.to_json<${typeText(member.type)}>(value, mut out, mut at),`,
    ),
    "        }",
  ].join("\n");

function choiceCodec({ name, members }: NamedType & { readonly kind: "choice" }) {
  return codec(
    name,
    writeMember(members),
    [
      "        let start = at",
      ...members.map(
        (member) =>
          `        if (try { std.Json.from_json_at<${typeText(member.type)}>(bytes, mut at, depth)? }) is .Ok(value) { return .${member.variant} { value } } else { at = start }`,
      ),
      `        fail wire.unexpected(start, "${name}")`,
    ].join("\n"),
  );
}

function unionCodec(type: NamedType & { readonly kind: "union" }) {
  const { name, tag, members } = type;

  return codec(
    name,
    writeMember(members),
    [
      `        match wire.tag_of(bytes, at, depth, ${quoted(tag)})? {`,
      ...members.map(
        (member) =>
          `            ${member.tags.map(quoted).join(" | ")} => .${member.variant} { value: std.Json.from_json_at<${typeText(member.type)}>(bytes, mut at, depth)? },`,
      ),
      `            _ => fail wire.unexpected(at, "${name}")`,
      "        }",
    ].join("\n"),
  );
}

export interface TypeSources {
  /** The types themselves, to read. */
  readonly types: string;
  /** Their JSON where `std.Json` cannot derive it. */
  readonly codecs: string;
  /** The tables of the patterns. */
  readonly patterns: string;
}

/** Everything `roots` reach, each type once, in the order it is first used. */
export function printTypes(namespace: string, roots: readonly BloodType[]): TypeSources {
  const named = new Map<string, { readonly type: BloodType; readonly value: NamedType }>();
  const refined = new Map<string, Rule>();
  const checked = new Map<string, Rule>();

  for (const root of roots)
    for (const type of typesIn(root)) {
      if (type.kind === "checked") checked.set(type.rule.name, type.rule);

      if (type.kind === "named") named.set(type.type.name, { type, value: type.type });

      if (type.kind === "named" && type.type.kind === "struct")
        for (const field of type.type.fields)
          if (field.type.kind === "checked" && isRefined(field.type.rule))
            refined.set(field.type.rule.name, field.type.rule);
    }

  const inGenerics = new Set(roots.flatMap((root) => [...rulesInGenerics(root)]));
  const patterns = new Map<string, Pattern>();

  for (const rule of checked.values())
    for (const pattern of patternsOf(rule.conditions)) patterns.set(pattern.name, pattern);
  const values = [...named.values()];

  return {
    types: [
      [...refined.values()].map((rule) => refinedSource(rule)).join("\n"),
      ...[...checked.values()].flatMap((rule) =>
        inGenerics.has(rule.name) ? [checkedSource(rule)] : [],
      ),
      ...values.map(({ value }) => declarationSource(value)),
    ]
      .filter((source) => source !== "")
      .join("\n\n"),
    codecs: values
      .flatMap(({ value }) => {
        if (value.kind === "literals") return [literalsCodec(value)];

        if (value.kind === "union") return [unionCodec(value)];

        if (value.kind === "choice") return [choiceCodec(value)];

        return hasOwnCodec(value) ? [structCodec(value)] : [];
      })
      .join("\n\n"),
    patterns: [...patterns.values()]
      .map((pattern) => patternSource(namespace, pattern))
      .join("\n\n"),
  };
}

/** The rules used as a `wire.Checked`: everywhere but a refined text that a struct holds directly. */
function* rulesInGenerics(type: BloodType, isField = false): Generator<string> {
  if (type.kind === "checked") {
    if (isField === false || isRefined(type.rule) === false) yield type.rule.name;
    yield* rulesInGenerics(type.rule.base);
  }

  if ("item" in type) yield* rulesInGenerics(type.item);

  if (type.kind === "record" && type.keys !== undefined) yield type.keys.name;

  if (type.kind !== "named") return;

  if (type.type.kind === "struct")
    for (const field of type.type.fields) yield* rulesInGenerics(field.type, true);

  if (type.type.kind === "union" || type.type.kind === "choice")
    for (const member of type.type.members) yield* rulesInGenerics(member.type);
}
