import { existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import type { ToolConfig } from "../config.ts";
import { AppSource } from "../permits/reader/source.ts";
import { readSourceConfig, type SourceConfig } from "../source-config.ts";

/**
 * A repository as one program of TypeScript, as its own `tsconfig.json` reads it. This folder knows no app: what it has to
 * know comes from `ts-to-blood.config.ts` and `source.json`.
 */
export interface App {
  readonly config: ToolConfig;
  /** The top of the repository. */
  readonly root: string;
  readonly checker: ts.TypeChecker;
  /** The source that production runs: no declarations, tests or other files that are left out. */
  readonly files: readonly ts.SourceFile[];
  readonly source: AppSource;
  /** Every TypeScript file of the source folders, loaded or not. */
  readonly all: readonly string[];
  /** `src/orders.ts`, from the top of the repository. */
  readonly pathOf: (file: ts.SourceFile) => string;
}

const OPTIONS: ts.CompilerOptions = {
  strict: true,
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  allowImportingTsExtensions: true,
};

function tsconfigOf(folder: string, root: string): ts.ParsedCommandLine | undefined {
  for (let at = folder; at.startsWith(root); at = dirname(at)) {
    const path = join(at, "tsconfig.json");

    if (existsSync(path))
      return ts.parseJsonConfigFileContent(
        ts.readConfigFile(path, ts.sys.readFile).config,
        ts.sys,
        at,
      );

    if (at === dirname(at)) break;
  }

  return undefined;
}

/**
 * With `asked` only those files and what they import are loaded: a whole large repository takes more memory than a check has.
 */
export function openApp(config: ToolConfig, sourceFile: string, asked?: readonly string[]): App {
  const source: SourceConfig = readSourceConfig(sourceFile);
  const root = resolve(dirname(sourceFile), source.repository);
  const folders = source.translated?.folders ?? source.folders;
  const leftOut = (source.translated?.leftOut ?? []).map((pattern) => new RegExp(pattern, "u"));
  const pathOf = (file: ts.SourceFile) => relative(root, file.fileName);

  const all = folders.flatMap((folder) =>
    ts.sys.readDirectory(
      join(root, folder),
      [".ts", ".tsx"],
      ["**/node_modules", "**/dist"],
      undefined,
    ),
  );

  const [first = ""] = folders;
  const parsed = tsconfigOf(join(root, first), root);
  const options = { ...(parsed?.options ?? OPTIONS), noEmit: true };
  const own = parsed?.fileNames ?? [];

  const roots =
    asked === undefined
      ? [...own, ...all]
      : [...own.filter((path) => path.endsWith(".d.ts")), ...asked.map((path) => join(root, path))];

  const program = ts.createProgram([...new Set(roots)], options);
  const checker = program.getTypeChecker();
  const wanted = new Set(all.map((path) => resolve(path)));

  const files = program
    .getSourceFiles()
    .filter(
      (file) =>
        wanted.has(resolve(file.fileName)) &&
        file.isDeclarationFile === false &&
        leftOut.some((pattern) => pattern.test(pathOf(file))) === false,
    )
    .toSorted((one, other) => one.fileName.localeCompare(other.fileName));

  const appSource = new AppSource(checker, config.permits.guards, config.procedures, pathOf);

  return { config, root, checker, files, source: appSource, pathOf, all };
}

export interface Position {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export function positionOf(app: App, node: ts.Node): Position {
  const file = node.getSourceFile();
  const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));

  return { file: app.pathOf(file), line: line + 1, column: character + 1 };
}

/** The nearest function, method or constant with a name around a node; empty at the top of a file. */
export function insideOf(node: ts.Node): string {
  for (let at: ts.Node | undefined = node.parent; at !== undefined; at = at.parent) {
    if ((ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at)) && at.name !== undefined)
      return at.name.getText();

    if (
      ts.isVariableDeclaration(at) &&
      at.initializer !== undefined &&
      ts.isSourceFile(at.parent.parent.parent)
    )
      return at.name.getText();
  }

  return "";
}

/** `notes.list`: the names of the objects and the constant that a procedure stands in. */
export function nameOfEntry(node: ts.Node): string {
  const names: string[] = [];

  for (let at: ts.Node | undefined = node.parent; at !== undefined; at = at.parent)
    if (ts.isPropertyAssignment(at) || ts.isVariableDeclaration(at))
      names.unshift(at.name.getText());
    else if (ts.isFunctionDeclaration(at) && at.name !== undefined) names.unshift(at.name.text);

  return names.join(".");
}
