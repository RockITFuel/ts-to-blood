import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { readSourceConfig, repositoryRootOf } from "../../source-config.ts";
import { WrongTarget } from "../failures.ts";
import type { Adapter, NamedFiles } from "./adapter.ts";

/** Which files somebody means: a file, a folder, or a name that the adapter knows. */

export type SourceKind = "pinned" | "worktree";

function walkTsFiles(root: string, folder: string): readonly string[] {
  const dir = resolve(root, folder);

  if (existsSync(dir) === false) return [];

  const entries = readdirSync(dir, { recursive: true, encoding: "utf8" });

  return entries
    .filter((entry) => entry.endsWith(".ts") && entry.includes("node_modules/") === false)
    .map((entry) => join(folder, entry).replaceAll("\\", "/"));
}

function git(repositoryRoot: string, given: readonly string[]): readonly string[] | undefined {
  const { status, stdout } = spawnSync("git", given, {
    cwd: repositoryRoot,
    maxBuffer: 1 << 28,
  });

  if (status !== 0) return undefined;

  return stdout
    .toString()
    .split("\0")
    .filter((path) => path.endsWith(".ts"));
}

/** The TypeScript of the source: of the working tree also what git has no word of yet. */
export function sourceFiles(kind: SourceKind, { isLeftOut }: Adapter): readonly string[] {
  const { commit, folders } = readSourceConfig();
  const root = repositoryRootOf();

  let all: readonly string[];

  if (kind === "pinned") {
    const listed = git(root, ["ls-tree", "-r", "-z", "--name-only", commit, "--", ...folders]);

    if (listed === undefined)
      throw new Error(`git ls-tree failed for commit \`${commit}\` in ${root}`);
    all = listed;
  } else {
    const listed = git(root, [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...folders,
    ]);

    all =
      listed !== undefined
        ? listed.filter((path) => existsSync(resolve(root, path)))
        : folders.flatMap((folder) => walkTsFiles(root, folder));
  }

  return [...new Set(all)].filter((path) => isLeftOut(path) === false).toSorted();
}

/** From where somebody stands, or from the top of the repository. */
function placesOf(repositoryRoot: string, given: string): readonly string[] {
  const absolute = isAbsolute(given) ? given : resolve(given);

  return [...new Set([relative(repositoryRoot, absolute), given.replace(/^\.\/|\/$/gu, "")])];
}

export function filesFor(given: string, all: readonly string[], adapter: Adapter): NamedFiles {
  if (given === "") throw new WrongTarget("`check` takes a file, a folder or a domain.");
  const root = repositoryRootOf();
  const sourceConfig = readSourceConfig();

  for (const path of placesOf(root, given)) {
    if (all.includes(path)) return { name: path, files: [path], notes: [] };
    const files = path === "" ? [] : all.filter((file) => file.startsWith(`${path}/`));

    if (files.length > 0) return { name: `${path}/`, files, notes: [] };
  }

  const named = given.includes("/") ? undefined : adapter.filesOfName(given, all);

  if (named !== undefined && named.files.length > 0) return named;
  const ends = all.filter((file) => file.endsWith(`/${given}`));
  const [only] = ends;

  if (only !== undefined && ends.length === 1) return { name: only, files: [only], notes: [] };

  if (ends.length > 1)
    throw new WrongTarget(`\`${given}\` is more than one file:\n  ${ends.join("\n  ")}`);

  const isThere = statSync(resolve(given), { throwIfNoEntry: false }) !== undefined;

  throw new WrongTarget(
    isThere
      ? `\`${given}\` holds no TypeScript of the source: that is ${sourceConfig.folders.join(" and ")}, without tests.`
      : `There is no file, folder or domain \`${given}\` in this source.`,
  );
}
