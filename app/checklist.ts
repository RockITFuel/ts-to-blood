import ts from "typescript";
import type { FunctionNode } from "../permits/reader/syntax.ts";
import { nameOf } from "../permits/reader/syntax.ts";
import { outsideCallsIn, reachedFrom } from "./calls.ts";
import { clockReads } from "./clock.ts";
import { tableOf, writesIn } from "./database-use.ts";
import { jobsIn } from "./jobs.ts";
import type { Procedure } from "./procedures.ts";
import { positionOf, type App } from "./program.ts";
import { repeatsOf, repeatsWords } from "./repeats.ts";

/**
 * What a port of one procedure has to be checked by, from the source of any repository with a config: who may, what is
 * refused and in which words, what it does outside, which tables, background work, the clock and a second request.
 */

export interface Checklist {
  readonly name: string;
  readonly place: string;
  readonly lines: readonly (readonly [string, readonly string[]])[];
}

const placeOf = (app: App, node: ts.Node) => {
  const { file, line } = positionOf(app, node);

  return `${file}:${line}`;
};

/** What somebody can hear: each thrown value with the texts that stand in it, else as it is written. */
function errorsIn(app: App, functions: readonly FunctionNode[]): readonly string[] {
  const found = new Set<string>();
  const fails = new Set(app.config.procedures.fails ?? []);

  const said = (thrown: ts.Expression) => {
    const texts: string[] = [];

    const look = (node: ts.Node): void => {
      if (ts.isStringLiteralLike(node)) texts.push(JSON.stringify(node.text));
      else if (ts.isTemplateExpression(node)) texts.push(node.getText());
      else ts.forEachChild(node, look);
    };

    look(thrown);
    const words = texts.length === 0 ? thrown.getText().replaceAll(/\s+/gu, " ") : texts.join(" ");

    found.add(`${words} (${placeOf(app, thrown)})`);
  };

  const look = (node: ts.Node): void => {
    if (ts.isThrowStatement(node)) said(node.expression);
    else if (ts.isCallExpression(node) && fails.has(nameOf(node.expression) ?? "")) {
      const [given] = node.arguments;

      if (given !== undefined) said(given);
    }

    ts.forEachChild(node, look);
  };

  for (const { body } of functions) if (body !== undefined) look(body);

  return [...found];
}

const SQL_TABLES = /\b(?:from|join|into|update)\s+(?:only\s+)?"?([a-z_][\w$]*)"?/giu;

/** Of Drizzle by the table that is named, of SQL text by the names in it. */
function tablesIn(app: App, functions: readonly FunctionNode[]): readonly string[] {
  const reads = new Map<string, string>();

  const writes = new Map(
    writesIn(app, functions).writes.map(({ table, place }) => [table.name, place]),
  );

  const look = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && nameOf(node.expression) === "from") {
      const table = tableOf(app, node.arguments[0]);

      if (table !== undefined) reads.set(table.name, placeOf(app, node));
    }

    if (
      ts.isStringLiteralLike(node) &&
      /^\s*(?:select|insert|update|delete|with)\b/iu.test(node.text)
    )
      for (const [, name = ""] of node.text.matchAll(SQL_TABLES))
        (/^\s*(?:insert|update|delete)/iu.test(node.text) ? writes : reads).set(
          name,
          placeOf(app, node),
        );

    ts.forEachChild(node, look);
  };

  for (const { body } of functions) if (body !== undefined) look(body);

  return [
    ...[...writes].map(([name, at]) => `WRITES ${name} (${at})`),
    ...[...reads].map(([name, at]) => `reads ${name} (${at})`),
  ];
}

export function checklistOf(app: App, procedure: Procedure): Checklist {
  const steps = app.source.stepsOf(procedure.call.expression);

  const functions = reachedFrom(app, [
    ...steps,
    // `withRole("clerk")` makes its guard: what it refuses with stands in the function that is called.
    ...steps.flatMap((step) => (ts.isCallExpression(step) ? [step.expression] : [])),
    ...procedure.call.arguments,
  ]);

  const files = [...new Set(functions.map((one) => one.getSourceFile()))];

  /** Whether a place of a file is in a function that this procedure reaches. */
  const isReached = ({ file, line }: { readonly file: string; readonly line: number }) =>
    functions.some((one) => {
      const source = one.getSourceFile();

      return (
        app.pathOf(source) === file &&
        line >= positionOf(app, one).line &&
        line <= source.getLineAndCharacterOfPosition(one.end).line + 1
      );
    });

  const rights = procedure.access.rights.map(
    ({ any, at }) => `${any.map(({ ask, action }) => action ?? ask).join(" or ")} (${at})`,
  );

  const clocks = files
    .flatMap((file) => clockReads(app, file, new Set()))
    .filter((one) => one.injected === undefined && isReached(one));

  const jobs = files.flatMap((file) => jobsIn(app, file)).filter(isReached);

  return {
    name: procedure.name,
    place: `${procedure.file}:${procedure.line}`,
    lines: [
      [
        "rights",
        [
          ...(rights.length === 0 ? ["none read"] : rights),
          ...procedure.access.told.map(({ words, at }) => `not followed: ${words} (${at})`),
        ],
      ],
      ["errors", errorsIn(app, functions)],
      [
        "outside",
        outsideCallsIn(
          app,
          functions.flatMap((one) => one.body ?? []),
        ).map(({ category, call, file, line }) => `${category} ${call} (${file}:${line})`),
      ],
      ["tables", tablesIn(app, functions)],
      [
        "jobs",
        jobs.map(
          ({ name, file, line, classed }) =>
            `${classed === undefined ? "JOB_UNCLASSIFIED" : classed.mode} ${name} (${file}:${line})`,
        ),
      ],
      ["clock", clocks.map(({ file, line, call }) => `CLOCK_RAW ${call} (${file}:${line})`)],
      ["repeats", [repeatsWords(repeatsOf(app, procedure.call))]],
    ],
  };
}

export const checklistText = ({ name, place, lines }: Checklist): string =>
  [
    `${name}  ${place}`,
    ...lines.flatMap(([title, items]) =>
      (items.length === 0 ? ["nothing found"] : items).map(
        (item, at) => `  ${(at === 0 ? title : "").padEnd(8)}  ${item}`,
      ),
    ),
  ].join("\n");
