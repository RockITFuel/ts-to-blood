import ts from "typescript";
import type { Finding } from "../cli/check/format.ts";
import { accessFindings } from "./access.ts";
import { outsideCallsIn, reachedFrom } from "./calls.ts";
import { clockReads } from "./clock.ts";
import { jobsIn } from "./jobs.ts";
import { countProcedures, proceduresOf, type Procedure } from "./procedures.ts";
import { positionOf, type App } from "./program.ts";
import { capturedIn, placesOf, sqlFindings } from "./sql.ts";

/**
 * What stands in the way of a port and is no form that the translator refuses: types that are gone, no procedure at all,
 * access that nobody can read,
 * a clock that nobody can set, a job that nobody classed, and a query that no capture saw.
 */

export interface GateInput {
  /** The files that were asked about, from the top of the repository. */
  readonly asked: readonly string[];
  /** `file#function` of what translates whole. */
  readonly translated: ReadonlySet<string>;
  /** A `.jsonl` file or a folder of the driver capture; without it no query was seen. */
  readonly capture: string | undefined;
  /** The command that shows whether one is repaired. */
  readonly verify: string;
}

export interface Gates {
  readonly findings: readonly Finding[];
  readonly unchecked: readonly string[];
  readonly notes: readonly string[];
}

type Said = Pick<Finding, "code" | "layer" | "about" | "file" | "line" | "why" | "change"> &
  Partial<Pick<Finding, "column" | "missing">>;

const error = (said: Said, verify: string): Finding => ({
  kind: "error",
  column: 1,
  missing: null,
  does: null,
  lookAt: null,
  needs: [],
  who: null,
  verify,
  ...said,
});

/** `import "./x"` gives no names, so nothing of it can be `any`. */
function specifierOf(statement: ts.Statement): ts.Expression | undefined {
  if (ts.isImportDeclaration(statement))
    return statement.importClause === undefined ? undefined : statement.moduleSpecifier;

  return ts.isExportDeclaration(statement) ? statement.moduleSpecifier : undefined;
}

/** An import that leads nowhere makes everything behind it `any`, and every answer about those types would be a guess. */
function brokenImports(
  app: App,
  asked: readonly ts.SourceFile[],
  verify: string,
): readonly Finding[] {
  const own = new Set(app.files);
  const reached = new Set(asked);
  const found: Finding[] = [];

  for (const file of reached)
    for (const statement of file.statements) {
      const moduleSpecifier = specifierOf(statement);

      if (moduleSpecifier === undefined || ts.isStringLiteral(moduleSpecifier) === false) continue;
      const symbol = app.checker.getSymbolAtLocation(moduleSpecifier);

      if (symbol === undefined) {
        const { line, column } = positionOf(app, moduleSpecifier);

        found.push(
          error(
            {
              code: "TYPE_ANY",
              layer: "types",
              about: moduleSpecifier.text,
              file: app.pathOf(file),
              line,
              column,
              missing: `the types of \`${moduleSpecifier.text}\``,
              why: "This import leads nowhere, so everything from it is `any` and nothing about it can be checked.",
              change:
                "Install the packages of the repository, or repair the path or the `paths` of its tsconfig.json.",
            },
            verify,
          ),
        );
        continue;
      }

      for (const declared of symbol.declarations ?? [])
        if (ts.isSourceFile(declared) && own.has(declared)) reached.add(declared);
    }

  return found;
}

/** Where a procedure calls what the config knows: with a port, or as no guard. */
function portLinesOf(app: App, { call }: Procedure): ReadonlySet<string> {
  const functions = reachedFrom(app, [...app.source.stepsOf(call.expression), ...call.arguments]);

  const calls = outsideCallsIn(
    app,
    functions.flatMap((one) => one.body ?? []),
  );

  const known = [
    ...app.config.outside.map(({ matches }) => matches),
    ...(app.config.permits.notGuards ?? []),
  ];

  return new Set(
    calls.flatMap((one) =>
      known.some((matches) => matches.test(one.call)) ? [`${one.file}:${one.line}`] : [],
    ),
  );
}

export function gatesOf(app: App, { asked, translated, capture, verify }: GateInput): Gates {
  const byPath = new Map(app.files.map((file) => [app.pathOf(file), file]));
  const files = asked.flatMap((path) => byPath.get(path) ?? []);
  const findings: Finding[] = [...brokenImports(app, files, verify)];
  const procedures = countProcedures(app);
  const notes: string[] = [];

  if (procedures === 0) {
    const { handler } = app.config.procedures;

    findings.push(
      error(
        {
          code: "NO_PROCEDURES",
          layer: "handler",
          about: "the source",
          file: asked[0] ?? ".",
          line: 1,
          missing: "a procedure",
          why: `No call of \`.${handler.join("` or `.")}\` was found, so there is nothing to port and nothing to hold against.`,
          change: "Say in `procedures` of ts-to-blood.config.ts how this repository makes one.",
        },
        verify,
      ),
    );
  }

  const own = new Set(asked);

  findings.push(
    ...accessFindings(proceduresOf(app, own), app.config.permits.tenantKeys, verify, (procedure) =>
      portLinesOf(app, procedure),
    ),
  );

  const injected: string[] = [];

  for (const file of files) {
    for (const read of clockReads(app, file, translated)) {
      if (read.injected !== undefined) {
        injected.push(`${read.file}:${read.line} ${read.call}: ${read.injected}`);
        continue;
      }

      findings.push(
        error(
          {
            code: "CLOCK_RAW",
            layer: "pure",
            about: read.inside,
            file: read.file,
            line: read.line,
            column: read.column,
            why: `\`${read.call}\` reads the clock where nobody can set it, so both sides cannot be asked at the same time.`,
            change: "Take the time as a parameter, or from a clock that the caller gives.",
          },
          verify,
        ),
      );
    }

    for (const job of jobsIn(app, file)) {
      if (job.classed !== undefined) {
        notes.push(`job ${job.name}: ${job.classed.mode}`);
        continue;
      }

      findings.push(
        error(
          {
            code: "JOB_UNCLASSIFIED",
            layer: "handler",
            about: job.name,
            file: job.file,
            line: job.line,
            column: job.column,
            missing: `jobs.classes["${job.name}"]`,
            why: `\`${job.call}\` is background work (${job.kind}), and nobody said how it moves.`,
            change: `"${job.name}": { mode: "side-by-side" }, or { mode: "durable", idempotencyKey: "…", lease: "…" }`,
          },
          verify,
        ),
      );
    }
  }

  const places = files.flatMap((file) => placesOf(app, file));
  findings.push(...sqlFindings(places, capture === undefined ? [] : capturedIn(capture), verify));

  if (injected.length > 0) notes.push(`clock, set from outside: ${injected.join("; ")}`);

  return {
    findings,
    unchecked: asked
      .filter((path) => byPath.has(path) === false)
      .map((path) => `gates: ${path} is not in the program`),
    notes,
  };
}
