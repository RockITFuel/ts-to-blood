import ts from "typescript";
import { openFiles, openLine, type OpenPart } from "../cli/scaffold/open-parts.ts";
import { snakeName } from "../cli/scaffold/literals.ts";
import { outsideStop } from "../cli/scaffold/outside-calls.ts";
import type { TextFile } from "../cli/verify/translation.ts";
import { BloodTypes } from "./blood-types.ts";
import { outsideCallsIn, reachedFrom, type OutsideCall } from "./calls.ts";
import { proceduresOf, rightsOf, isTenantBound, type Procedure } from "./procedures.ts";
import type { App } from "./program.ts";

/**
 * The start of a port in Blood, for any repository with a config. It never passes `blood check`: every call that leaves the
 * program stops it, and so do the rights and the body of each operation, which somebody has to write.
 */

export interface Skeleton {
  readonly files: readonly TextFile[];
  /** Every call that has a stop, once per operation that can reach it. */
  readonly calls: readonly OutsideCall[];
}

const pascal = (text: string) =>
  snakeName(text)
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");

interface Field {
  readonly name: string;
  readonly type: string;
  readonly blood: string | undefined;
}

/** The properties of `input` of the handler; an alias such as `OrderId` is taken from how the source writes it. */
function inputOf(app: App, types: BloodTypes, { call }: Procedure): readonly Field[] {
  const handler = app.source.functionOf(call.arguments[0]);
  const [first] = handler?.parameters ?? [];
  const input = first && app.checker.getTypeAtLocation(first).getProperty("input");

  if (first === undefined || input === undefined) return [];

  return app.checker
    .getTypeOfSymbolAtLocation(input, first)
    .getProperties()
    .map((property) => {
      const declared = property.valueDeclaration;

      const written =
        declared !== undefined && ts.isPropertySignature(declared) ? declared.type : undefined;

      const type = app.checker.getTypeOfSymbolAtLocation(property, first);
      const text = written?.getText() ?? app.checker.typeToString(type);

      return {
        name: snakeName(property.name),
        type: text,
        blood: types.of(type, property.name, text),
      };
    });
}

/** One operation, or what stands for the calls of the asked files that no operation reaches. */
function partsOf(
  app: App,
  name: string,
  calls: readonly OutsideCall[],
  own: readonly OpenPart[],
): readonly OpenPart[] {
  return [
    ...own,
    ...calls.map((call, at) =>
      outsideStop(call, app.config, { name: `${pascal(name)}Call${at + 1}` }),
    ),
  ];
}

const written = (app: App, procedure: Procedure, fields: readonly Field[]) => {
  const at = `${procedure.file}:${procedure.line}`;
  const rights = rightsOf(procedure).map(({ ask, action }) => action ?? ask);
  const { tenantKeys } = app.config.permits;

  const tenant =
    tenantKeys.length === 0 || isTenantBound(procedure, tenantKeys)
      ? ""
      : `; no right names ${tenantKeys.join(" or ")}`;

  const part = (kind: OpenPart["kind"], suffix: string, why: string): OpenPart => ({
    kind,
    name: `${pascal(procedure.name)}${suffix}`,
    why,
    at,
  });

  return [
    part(
      "access",
      "Access",
      `ACCESS: ${rights.length === 0 ? "no right was read" : rights.join(" and ")}${tenant} — write the permit`,
    ),
    ...fields.flatMap((field) =>
      field.blood === undefined
        ? [
            part(
              "answers",
              `Type${pascal(field.name)}`,
              `TYPE: no Blood type for ${field.type} of ${field.name} — name it in \`types\` of ts-to-blood.config.ts`,
            ),
          ]
        : [],
    ),
    part("answers", "Body", `LOGIC: what ${procedure.name} does — write it`),
  ];
};

/** `asked` are the files from the top of the repository that the skeleton is for. */
export function skeletonOf(app: App, asked: ReadonlySet<string>): Skeleton {
  const procedures = proceduresOf(app, asked);
  const calls: OutsideCall[] = [];
  const parts: OpenPart[] = [];
  const operations: string[] = [];
  const types = new BloodTypes(app);

  for (const procedure of procedures) {
    const { call } = procedure;
    const functions = reachedFrom(app, [...app.source.stepsOf(call.expression), ...call.arguments]);

    const outside = outsideCallsIn(
      app,
      functions.flatMap((one) => one.body ?? []),
    );

    const fields = inputOf(app, types, procedure);
    const own = partsOf(app, procedure.name, outside, written(app, procedure, fields));

    calls.push(...outside);
    parts.push(...own);

    const parameters = fields
      .flatMap(({ name, blood }) => (blood === undefined ? [] : [`${name}: ${blood}`]))
      .join(", ");

    operations.push(
      `fn ${snakeName(procedure.name)}(${parameters}) {\n${own.map((one) => `    ${openLine(one)}`).join("\n")}\n}`,
    );
  }

  // A job, a helper or a line at the top of a file that no operation reaches still has its calls to port.
  const stopped = new Set(calls.map(({ file, line, column }) => `${file}:${line}:${column}`));

  const rest = outsideCallsIn(
    app,
    app.files.filter((file) => asked.has(app.pathOf(file))),
  ).filter(({ file, line, column }) => stopped.has(`${file}:${line}:${column}`) === false);

  if (rest.length > 0) {
    const own = partsOf(app, "outside operations", rest, []);
    calls.push(...rest);
    parts.push(...own);

    operations.push(
      `fn outside_operations() {\n${own.map((one) => `    ${openLine(one)}`).join("\n")}\n}`,
    );
  }

  return {
    calls,
    files: [
      {
        path: "operations.blood",
        text: `namespace skeleton\n\n${[...types.declarations(), ...operations].join("\n\n")}\n`,
      },
      ...openFiles("skeleton", parts),
    ],
  };
}
