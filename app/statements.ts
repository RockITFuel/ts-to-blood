import type ts from "typescript";
import { textLiteral } from "../cli/scaffold/literals.ts";
import { shapeOf } from "../capture/src/shapes.ts";
import { statementsIn, type Line, type Statement } from "../capture/src/statement.ts";
import type { Finding } from "../cli/check/format.ts";
import { identifier, NameRegistry, pascal, snake } from "../contracts/standard/names.ts";
import { reachedFrom } from "./calls.ts";
import type { Procedure } from "./procedures.ts";
import { positionOf, type App } from "./program.ts";
import { placesOf, sqlFindings } from "./sql.ts";

/**
 * What each procedure sends to Postgres, from a capture at the driver, written as Blood: for each text its parameters, its
 * row and the SQL, with which field of the answer each column becomes. A port is written from this; it is not the port.
 */

/** The numbers of `pg_type` for what has a type of its own in Blood; everything else comes as text. */
const TYPES = new Map<number, string>([
  [16, "bool"],
  [20, "i64"],
  [21, "i64"],
  [23, "i64"],
  [700, "f64"],
  [701, "f64"],
  [114, "std.json.Value"],
  [3802, "std.json.Value"],
  [1000, "Vec<bool>"],
  [1007, "Vec<i64>"],
  [1009, "Vec<str>"],
  [1015, "Vec<str>"],
]);

/** A moment or an exact number stays the text that Postgres sent, and says what it is. */
const NOTES = new Map<number, string>([
  [1082, "a date"],
  [1114, "a moment without a zone"],
  [1184, "a moment"],
  [1700, "an exact number"],
  [2950, "a uuid"],
]);

const TABLES = /\b(?:from|join|into|update)\s+(?:only\s+)?"?([a-z_][\w$]*)"?/giu;

export interface Captured {
  readonly statements: readonly Statement[];
  /** By site: what `select({ … })` calls its columns. */
  readonly selected: ReadonlyMap<string, readonly string[]>;
}

export function capturedFrom(lines: readonly Line[]): Captured {
  return {
    statements: statementsIn(lines),
    selected: new Map(
      lines.flatMap((line) => (line.kind === "selected" ? [[line.site, line.properties]] : [])),
    ),
  };
}

const commented = (text: string) => `/// ${text.replaceAll(/\s+/gu, " ").trim()}`;

interface Text {
  readonly statement: Statement;
  times: number;
  emptyTimes: number;
}

/** Each text of a place once, a list of any length being one. */
function textsAt(statements: readonly Statement[]): readonly Text[] {
  const found = new Map<string, Text>();

  for (const statement of statements) {
    const shape = shapeOf(statement.text, statement.parameters).text;
    const known = found.get(shape) ?? { statement, times: 0, emptyTimes: 0 };

    known.times += 1;
    known.emptyTimes += statement.rows === 0 ? 1 : 0;
    found.set(shape, known);
  }

  return [...found.values()];
}

function fieldsOf(
  { columns = [], oids = [] }: Statement,
  properties: readonly string[] | undefined,
): readonly string[] {
  const names = new NameRegistry();

  return columns.flatMap((column, at) => {
    const oid = oids[at] ?? 0;
    const property = properties?.[at];
    const field = names.claim([snake(property ?? column) || "column"], `${at}`);
    const note = NOTES.get(oid);

    const said = [
      property === undefined ? undefined : `answer field ${property} <- column ${column}`,
      note,
    ].filter((one) => one !== undefined);

    return [
      ...(said.length === 0 ? [] : [`    ${commented(said.join("; "))}`]),
      `    pub ${identifier(field)}: ${TYPES.get(oid) ?? "str"},`,
    ];
  });
}

function written(name: string, text: Text, properties: readonly string[] | undefined): string {
  const { statement, times, emptyTimes } = text;
  const sql = statement.text;
  const writes = /^\s*(?:insert|update|delete)/iu.test(sql);
  const locks = /\bfor\s+(?:no\s+key\s+)?(?:update|share)\b[^)]*$/iu.exec(sql)?.[0];
  const tables = [...new Set([...sql.matchAll(TABLES)].map(([, table = ""]) => table))];

  const parameters = statement.parameters.map(
    (value, at) =>
      `    ${commented(`$${at + 1}, such as ${value === null ? "NULL" : JSON.stringify(value.slice(0, 60))}`)}\n    pub p${at + 1}: ${value === null ? "Option<str>" : "str"},`,
  );

  const fields = fieldsOf(statement, properties);

  const head = [
    `${writes ? "Writes" : "Reads"} ${tables.join(", ") || "no table"}${locks === undefined ? "" : `; locks: ${locks.trim()}`}.`,
    `Sent ${times} time(s), ${emptyTimes} of them with no row.`,
    statement.transaction === null ? "Outside a transaction." : "In a transaction.",
  ];

  return [
    head.map(commented).join("\n"),
    `pub struct ${name} {\n${parameters.join("\n")}\n}`,
    ...(fields.length === 0 ? [] : [`pub struct ${name}Row {\n${fields.join("\n")}\n}`]),
    `pub fn ${snake(name)}_sql() -> str { ${textLiteral(sql)} }`,
  ].join("\n");
}

export interface Overview {
  /** Per procedure that sends something or should. */
  readonly procedures: readonly {
    readonly name: string;
    readonly blood: string;
    readonly findings: readonly Finding[];
  }[];
}

/** `asked` are the files from the top of the repository whose places are shown. */
export function overviewOf(
  app: App,
  procedures: readonly Procedure[],
  { statements, selected }: Captured,
  verify: string,
): Overview {
  const places = app.files.flatMap((file) => placesOf(app, file));
  const names = new NameRegistry();

  return {
    procedures: procedures.flatMap((procedure) => {
      const functions = reachedFrom(app, [
        ...app.source.stepsOf(procedure.call.expression),
        ...procedure.call.arguments,
      ]);

      const own = places.filter(({ place }) => functions.some((one) => holds(app, one, place)));

      if (own.length === 0) return [];
      const parts: string[] = [];

      for (const place of own) {
        const sites = new Set(place.sites.map((site) => site.slice(0, site.lastIndexOf(":"))));

        const sent = statements.filter(
          ({ site }) => site !== null && sites.has(site.slice(0, site.lastIndexOf(":"))),
        );

        for (const [at, text] of textsAt(sent).entries()) {
          const name = names.claim(
            [pascal(`${procedure.name} ${place.inside || "query"} ${at + 1}`)],
            text.statement.text,
          );

          parts.push(
            [
              commented(`${place.place}, in ${place.inside || "the top of the file"}`),
              written(name, text, selected.get(text.statement.site ?? "")),
            ].join("\n"),
          );
        }
      }

      const findings = sqlFindings(own, statements, verify);

      // `//` and not `///`: a doc comment has to stand on a definition.
      const header = [
        `Procedure ${procedure.name}`,
        ...findings.map(({ code, file, line }) => `${code} ${file}:${line}`),
      ].map((line) => `// ${line}`);

      return [
        {
          name: procedure.name,
          blood: [header.join("\n"), ...parts].join("\n\n"),
          findings,
        },
      ];
    }),
  };
}

/** Whether a place stands inside a function. */
function holds(app: App, one: ts.SignatureDeclaration, place: string): boolean {
  const at = place.lastIndexOf(":");
  const file = one.getSourceFile();
  const line = Number(place.slice(at + 1));
  const { line: first } = positionOf(app, one);
  const last = file.getLineAndCharacterOfPosition(one.end).line + 1;

  return app.pathOf(file) === place.slice(0, at) && line >= first && line <= last;
}
