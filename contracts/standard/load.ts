import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { Predicate, Schema } from "effect";
import type { StandardSchema } from "./standard-schema.ts";

/**
 * Loads a file of an app to read its schemas, without starting the app. Its own files run, and every
 * package beside the ones that are named is a stand-in that does nothing: no database, no network,
 * no server and no settings. A process does this once and ends (`load-command.ts`), for it changes
 * what the process has.
 *
 * A stand-in can end up in a schema, as the bound of a number that comes from a package. That would
 * be another schema than the app has, so a stand-in refuses to be a text or a number: the file then
 * fails, and the message names the package that has to be loaded for real.
 */

const INPUT = Symbol("the schema that was given to .input");

const NAME = Symbol("what a stand-in is for");

const STAND_IN = "standInFor";

const RUNNING = "filesThatRun";

/** What a procedure was built with, as far as it was built on a stand-in. */
interface StandIn {
  readonly [INPUT]?: StandardSchema;
  readonly [NAME]: string;
}

export const isStandIn = <Value>(value: Value): value is Value & StandIn =>
  Predicate.isFunction(value) && NAME in value;

export const isStandardSchema = <Value>(value: Value): value is Value & StandardSchema =>
  Predicate.hasProperty(value, "~standard") &&
  Predicate.hasProperty(value["~standard"], "validate");

/** Every call and every property gives another one, that keeps the input it was built with. */
function standIn(name: string, input?: StandardSchema): StandIn {
  const target = Object.assign(() => undefined, { [NAME]: name, [INPUT]: input });

  const used = () => {
    throw new Error(`a value of ${name} is needed to load this: give it with --load`);
  };

  return new Proxy(target, {
    get(own, key) {
      if (key === INPUT || key === NAME) return Reflect.get(own, key);

      // Something that waits for it gets the stand-in, and does not wait for ever.
      if (key === "then") return undefined;

      if (key === Symbol.toPrimitive) return used;

      if (key === Symbol.iterator) return () => [][Symbol.iterator]();

      if (key === "input")
        return <Given>(schema: Given) => standIn(name, isStandardSchema(schema) ? schema : input);

      return standIn(name, input);
    },
    has: (own, key) => key in own,
    apply: () => standIn(name, input),
    construct: () => standIn(name, input),
    set: () => true,
  });
}

export const inputOf = <Value>(value: Value): StandardSchema | undefined =>
  isStandIn(value) ? value[INPUT] : undefined;

const Paths = Schema.fromJsonString(
  Schema.Struct({
    compilerOptions: Schema.optionalKey(
      Schema.Struct({
        paths: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(Schema.String))),
      }),
    ),
  }),
);

export interface LoadOptions {
  /** The folder with the source and its `tsconfig.json`. */
  readonly root: string;
  /** Packages that run for real: the schema library, and what its schemas take values from. */
  readonly packages: readonly string[];
  /** Files of the app that are stand-ins as well, for they cannot run here. */
  readonly leftOut: ReadonlySet<string>;
}

const ENDS = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

const sourceFile = (path: string): string | undefined =>
  [...ENDS.map((end) => `${path}${end}`), path.replace(/\.js$/u, ".ts")].find(
    (one) => /\.tsx?$/u.test(one) && existsSync(one),
  );

const IMPORT = /^import\s+([^;"']+?)\s+from\s+["']([^"']+)["'];?|^import\s+["'][^"']+["'];?/gmu;

const EXPORT_FROM = /^export\s*\{([^}]*)\}\s*from\s*["']([^"']+)["'];?/gmu;

const EXPORT_ALL = /^export\s+\*\s+from\s+["']([^"']+)["'];?/gmu;

/** Registers with Bun how files of the app are loaded. */
export function standInForPackages({ root, packages, leftOut }: LoadOptions): void {
  const config = join(root, "tsconfig.json");
  const { compilerOptions } = Schema.decodeUnknownSync(Paths)(readFileSync(config, "utf8"));
  const paths = compilerOptions?.paths ?? {};

  const running: string[] = [];
  Reflect.set(globalThis, STAND_IN, standIn);
  Reflect.set(globalThis, RUNNING, running);

  /** Where an import really goes; `undefined` when a stand-in takes its place. */
  const targetOf = (from: string, name: string): string | undefined => {
    if (packages.some((one) => name === one || name.startsWith(`${one}/`)))
      return createRequire(join(root, "package.json")).resolve(name);

    const file = name.startsWith(".")
      ? sourceFile(resolve(dirname(from), name))
      : (paths[name] ?? [])
          .map((path) => sourceFile(resolve(root, path)))
          .find((one) => one !== undefined);

    return file === undefined || leftOut.has(file) ? undefined : file;
  };

  const standsFor = (names: string, name: string) => {
    const made = `globalThis.${STAND_IN}(${JSON.stringify(name)})`;
    const [, first, rest] = /^([\w$]+)?\s*,?\s*(.*)$/su.exec(names.trim()) ?? [];
    const all = /^\*\s+as\s+([\w$]+)$/u.exec(rest ?? "")?.[1];

    return [
      first === undefined ? "" : `const ${first} = ${made};`,
      all === undefined ? "" : `const ${all} = ${made};`,
      rest?.startsWith("{") === true
        ? `const ${rest.replaceAll(/\s+as\s+/gu, ": ")} = ${made};`
        : "",
    ].join(" ");
  };

  const rewrite = (path: string, code: string): string => {
    // A file can hand on names of several others, and each needs a name of its own here.
    let given = 0;

    return code
      .replaceAll(EXPORT_FROM, (_, names: string, name: string) => {
        const pairs = names
          .split(",")
          .map((one) => one.trim().split(/\s+as\s+/u))
          .filter(([own]) => own !== "")
          .map(([own, as]) => {
            given += 1;

            return { own, as: as ?? own, here: `given${given}` };
          });

        const inside = pairs.map(({ own, here }) => `${own} as ${here}`).join(", ");
        const outside = pairs.map(({ here, as }) => `${here} as ${as}`).join(", ");

        return `import { ${inside} } from ${JSON.stringify(name)};\nexport { ${outside} };`;
      })
      .replaceAll(EXPORT_ALL, (_, name: string) => {
        const target = targetOf(path, name);

        return target === undefined ? "" : `export * from ${JSON.stringify(target)};`;
      })
      .replaceAll(IMPORT, (_, names: string | undefined, name: string | undefined) => {
        // An import without names is only there for what it does.
        if (names === undefined || name === undefined) return "";
        const target = targetOf(path, name);

        return target === undefined
          ? standsFor(names, name)
          : `import ${names} from ${JSON.stringify(target)};`;
      });
  };

  Bun.plugin({
    name: "stand-ins",
    setup(build) {
      build.onLoad({ filter: /\.tsx?$/u }, ({ path }) => {
        const text = readFileSync(path, "utf8");

        if (path.startsWith(`${root}/`) === false || path.includes("/node_modules/"))
          return { contents: text, loader: path.endsWith("x") ? "tsx" : "ts" };

        const code = new Bun.Transpiler({
          loader: path.endsWith("x") ? "tsx" : "ts",
          target: "bun",
        }).transformSync(text);

        // Which file was running when it failed: the one that has to be left out.
        return {
          contents: `globalThis.${RUNNING}.push(${JSON.stringify(path)});\n${rewrite(path, code)}\nglobalThis.${RUNNING}.pop();`,
          loader: "js",
        };
      });
    },
  });

  // What an app does at its start that reaches outside, or ends the process.
  Reflect.set(globalThis, "fetch", standIn("fetch"));

  Reflect.set(process, "exit", () => {
    throw new Error("the file ends the process while it is loaded");
  });
}

/** The file that was running when a load failed. */
export function fileThatFailed(): string | undefined {
  const running: unknown = Reflect.get(globalThis, RUNNING);

  return Array.isArray(running) ? running.findLast(Predicate.isString) : undefined;
}

export interface FoundSchema {
  /** The names from the export to it: `tags.list`. */
  readonly name: string;
  /** It is the input of a procedure, and no schema that is exported itself. */
  readonly isInput: boolean;
  readonly schema: StandardSchema;
}

/** Schemas and inputs of procedures among the exports of a file, by their path. */
export function* schemasIn<Value>(
  value: Value,
  path: readonly string[] = [],
): Generator<FoundSchema> {
  const name = path.join(".");
  const input = inputOf(value);

  if (input !== undefined) yield { name, isInput: true, schema: input };
  else if (isStandIn(value)) return;
  else if (isStandardSchema(value)) yield { name, isInput: false, schema: value };
  else if (Predicate.isObject(value) && path.length < 6)
    for (const [key, own] of Object.entries(value)) yield* schemasIn(own, [...path, key]);
}

/** Whether a stand-in is anywhere in a schema, but for its functions: those are told as losses. */
export function standInWithin<Value>(value: Value, seen = new Set<unknown>()): string | undefined {
  if (isStandIn(value)) return value[NAME];

  if (Predicate.isObject(value) === false || seen.has(value)) return undefined;
  seen.add(value);

  for (const own of Object.values(value)) {
    const found = standInWithin(own, seen);

    if (found !== undefined) return found;
  }

  return undefined;
}
