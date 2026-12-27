import ts from "typescript";
import type { AskedRight } from "../permits/model.ts";
import { GuardReader, type EntryRead } from "../permits/reader.ts";
import { nameOfEntry, positionOf, type App, type Position } from "./program.ts";

export interface Procedure extends Position {
  /** `orders.cancel` */
  readonly name: string;
  readonly call: ts.CallExpression;
  readonly access: EntryRead;
}

/**
 * The procedures of the loaded files, or of the `asked` ones, found by the shape that the config gives, with the rights that
 * their guards ask. Reading rights type-checks all that a procedure reaches, so nothing is read that nobody asked for.
 */
export function proceduresOf(app: App, asked?: ReadonlySet<string>): readonly Procedure[] {
  const reader = new GuardReader(
    app.checker,
    app.config.permits.guards,
    app.config.procedures,
    app.pathOf,
  );

  const files =
    asked === undefined ? app.files : app.files.filter((file) => asked.has(app.pathOf(file)));

  return files.flatMap((file) =>
    reader.entriesIn(file).map((call) =>
      Object.assign(positionOf(app, call.expression), {
        line: positionOf(app, call.arguments[0] ?? call).line,
        name: nameOfEntry(call),
        call,
        access: reader.read(call),
      }),
    ),
  );
}

/** How many procedures the whole source has, from its text alone: no types are needed to see the shape. */
export const countProcedures = (app: App): number =>
  app.all.reduce((count, path) => {
    const text = ts.sys.readFile(path) ?? "";

    if (app.config.procedures.handler.some((name) => text.includes(`.${name}(`)) === false)
      return count;
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);

    return count + app.source.entriesIn(file).length;
  }, 0);

export const rightsOf = ({ access }: Procedure): readonly AskedRight[] =>
  access.rights.flatMap(({ any }) => any);

/** A right that no key of a tenant stands in holds for everybody with the role, whosever the data is. */
export const isTenantBound = (procedure: Procedure, tenantKeys: readonly string[]): boolean =>
  rightsOf(procedure).some(({ on }) => tenantKeys.some((key) => Object.hasOwn(on, key)));
