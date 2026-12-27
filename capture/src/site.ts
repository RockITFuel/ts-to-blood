import { existsSync, realpathSync } from "node:fs";
import { relative } from "node:path";

/**
 * Where a query starts. A builder is made in the code of the handler and sent much later, from a
 * queue of the engine, so a stack in the driver no longer shows it. The place goes along as a comment
 * in the text, which the driver takes off again: what Postgres gets is what it got before.
 */

const MARK = /\s*\/\*site:([^*]+)\*\/\s*$/u;

export const withSite = (text: string, site: string | undefined): string =>
  site === undefined || MARK.test(text) ? text : `${text} /*site:${site}*/`;

export function takeSite(text: string): { readonly text: string; readonly site: string | null } {
  const found = MARK.exec(text);

  return found === null
    ? { text, site: null }
    : { text: text.slice(0, found.index), site: found[1] ?? null };
}

const FRAME = /(?:\(|at )(?:file:\/\/)?(\/[^():]+):(\d+):(\d+)\)?$/u;

const realRoot = (root: string): string => {
  try {
    return existsSync(root) ? realpathSync(root) : root;
  } catch {
    return root;
  }
};

/** The first frame in the source, and not in a package or in this folder. */
export function siteIn(stack: string, root: string): string | undefined {
  const real = realRoot(root);
  const selfDir = realRoot(import.meta.dirname);

  for (const line of stack.split("\n")) {
    const [, path, row, column] = FRAME.exec(line.trim()) ?? [];

    if (path === undefined || path.includes("/node_modules/")) continue;

    if (path.startsWith(import.meta.dirname) || path.startsWith(selfDir)) continue;

    if (path.startsWith(`${root}/`)) return `${relative(root, path)}:${row}:${column}`;

    if (path.startsWith(`${real}/`)) return `${relative(real, path)}:${row}:${column}`;
  }

  return undefined;
}

/** Taken with more frames than usual: a query can start deep in helpers of a package. */
export function siteHere(root: string): string | undefined {
  const before = Error.stackTraceLimit;
  Error.stackTraceLimit = 40;
  const { stack = "" } = new Error("site");
  Error.stackTraceLimit = before;

  return siteIn(stack, root);
}

const stackHere = () => new Error("stack").stack ?? "";

const callsLast = () => stackHere();

/**
 * The engine of Bun forgets a function whose last step is the call itself, `() => db.execute(..)`, and
 * the place would then be that of its caller, with nothing that shows it. So this refuses to start.
 */
export function requireWholeStacks(): void {
  const stack = callsLast();

  if (stack.includes("callsLast") === false)
    throw new Error("Start this with BUN_JSC_useTailCalls=0: without it places are wrong");
}
