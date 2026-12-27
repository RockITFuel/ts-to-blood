import type { Gates } from "../../app/gates.ts";
import { readSourceConfig } from "../../source-config.ts";
import { WrongTarget } from "../failures.ts";
import type { Adapter, LayerFinding } from "./adapter.ts";
import { filesFor, sourceFiles, type SourceKind } from "./files.ts";
import { answer, STATUS, type Finding, type Report, type Status } from "./format.ts";

/**
 * `cli.ts check <file|folder|domain>`: runs migration readiness gates (jobs, raw clocks,
 * SQL capture coverage, access guards, broken imports / collapsed types, procedure discovery)
 * and any configured adapter layers.
 */

export interface CheckOptions {
  readonly isJson: boolean;
  /** `pinned` for the commit in `source.json`; `worktree` (default) for the working tree. */
  readonly source: string | undefined;
  /** How many findings the text output shows. */
  readonly top: number;
  readonly isStrict?: boolean;
  /** Repository gates configured from `ts-to-blood.config.ts`. */
  readonly gates?: GatesOf | undefined;
}

export type GatesOf = (
  files: readonly string[],
  translated: ReadonlySet<string>,
  given: string,
) => Gates;

export async function check(
  given: string,
  options: CheckOptions,
  adapter: Adapter,
): Promise<Status> {
  try {
    const { text, status } = answer(await reportOf(given, options, adapter), options);

    console.log(text);

    return status;
  } catch (error) {
    // Wrong or broken target is unchecked (2), not findings (1).
    const said = error instanceof Error ? error : new Error(String(error));
    const message = said instanceof WrongTarget ? said.message : (said.stack ?? said.message);

    if (options.isJson)
      console.log(JSON.stringify({ version: 1, status: 2, failed: message }, null, 2));
    console.error(message);

    return STATUS.unchecked;
  }
}

async function reportOf(
  given: string,
  { source, gates }: CheckOptions,
  adapter: Adapter,
): Promise<Report> {
  if (source !== undefined && source !== "pinned" && source !== "worktree")
    throw new WrongTarget("`check` reads `--source worktree` (what stands here) or `pinned`.");
  const kind: SourceKind = source ?? "worktree";
  const from = performance.now();
  const { name, files, notes } = filesFor(given, sourceFiles(kind, adapter), adapter);

  const layers = await adapter.layersOf(name, files, kind === "pinned");

  // Gates inspect the working tree, where active edits live.
  const gated = kind === "worktree" ? gates?.(files, new Set(), given) : undefined;
  const seconds = ((performance.now() - from) / 1000).toFixed(1);
  const { commit } = readSourceConfig();

  return {
    asked: [
      ...(gated === undefined
        ? []
        : [
            {
              name: `gates of ${name}`,
              isDone: gated.findings.every((one) => one.kind === "warning"),
              said: `${gated.findings.length} findings`,
            },
          ]),
      ...layers.map(({ name: layer, items, findings: own, basis }) => ({
        name: `${layer} of ${name}`,
        isDone: own.every((one) => one.kind === "warning"),
        said: `${own.length} findings in ${items}, from ${basis}`,
      })),
    ],
    findings: [
      ...layers.flatMap(({ findings: own }) => own.map((one) => foundIn(one, given))),
      ...(gated?.findings ?? []),
    ],
    unchecked: [
      ...(gates !== undefined && kind !== "worktree"
        ? ["gates: not run on the pinned commit; leave --source out"]
        : []),
      ...(gated?.unchecked ?? []),
      ...layers.flatMap(({ name: layer, changed }) =>
        changed.map((file) => `${layer}: ${file} changed after the report was made`),
      ),
    ],
    notes: [
      kind === "worktree"
        ? `read: ${files.length} file(s) from the working tree`
        : `read: ${files.length} file(s) from pinned commit ${commit.slice(0, 10)}`,
      ...(gated?.notes ?? []),
      ...notes,
      `${seconds} s`,
    ],
  };
}

function foundIn(
  { layer, kind, file, line, code, inside, reason, change, more }: LayerFinding,
  given: string,
): Finding {
  return {
    kind,
    code,
    layer,
    about: inside,
    file,
    line,
    column: 1,
    missing: null,
    does: null,
    why: reason,
    change,
    lookAt: more === null ? null : `${more}: says more than this report`,
    verify: `cli.ts check ${given}`,
    who: null,
    needs: [code],
  };
}
