import { existsSync } from "node:fs";
import type { Adapter } from "./cli/check/adapter.ts";
import type { Guard } from "./permits/model.ts";
import type { EntryShape } from "./permits/reader/types.ts";

/**
 * What the tool has to know of one repository: `ts-to-blood.config.ts`. A field is only here when something reads it. This file
 * and what it checks need no package, for looking something up works before anything is installed.
 */

/** A call that leaves the program, and what stands for it in Blood. */
export interface OutsidePort {
  /** The call as the tool names it: `Mailer.send`, `node:fs: readFileSync`. */
  readonly matches: RegExp;
  /** The service in Blood that does it: `app.Storage`. Only one that exists. */
  readonly port: string;
}

export type JobKind = "cron" | "producer" | "consumer" | "sync";

/** How a background job moves: it runs beside the old one on the same Postgres, or it becomes a durable workflow. */
export type JobClass =
  | { readonly mode: "side-by-side" }
  | {
      readonly mode: "durable";
      readonly idempotencyKey: string;
      readonly lease?: string;
      readonly timeout?: string;
    };

export interface ToolConfig {
  /** The `source.json` of this repository, from the folder of the config; without it `--source-file`, else the tool's own. */
  readonly source?: string;
  /** How a procedure is made: which methods of a chain take a guard and which the handler. */
  readonly procedures: EntryShape & { readonly roots: readonly string[] };
  readonly permits: {
    readonly guards: readonly Guard[];
    /** The keys of a right that say whose data it is, such as `tenantId`; empty for an app with roles only. */
    readonly tenantKeys: readonly string[];
    /** Calls without code that are known to decide no access, by name: `RateLimiter.take`. */
    readonly notGuards?: readonly RegExp[];
  };
  /** The name of a type in TypeScript and the type that Blood has for it. */
  readonly types: Readonly<Record<string, string>>;
  readonly outside: readonly OutsidePort[];
  /** Modules that only calculate or describe, such as a schema library: a call of them is no call outside. */
  readonly libraries: RegExp;
  /** Modules that reach the database: the SQL gates read those calls. */
  readonly database: RegExp;
  readonly jobs: {
    /** Calls that start background work, beside those that the tool knows by itself. */
    readonly starts: readonly { readonly matches: RegExp; readonly kind: JobKind }[];
    /** By the name of the job: its first text argument, else `file#function`. */
    readonly classes: Readonly<Record<string, JobClass>>;
  };
  /** What `check` reads beside the gates: domains and the reports of other layers. */
  readonly adapter?: () => Promise<Adapter>;
}

/** The config lacks something or has something that nothing reads. One line per problem, each with what to write instead. */
export class WrongConfig extends Error {
  override readonly name = "WrongConfig";
}

/** Only for the type: an editor then says what fits. */
export const defineConfig = (config: ToolConfig): ToolConfig => config;

const EXAMPLES: Readonly<Record<keyof ToolConfig, string>> = {
  source: 'source: "source.json"',
  procedures: 'procedures: { middleware: ["use"], handler: ["handler"], roots: ["builder"] }',
  permits: 'permits: { guards: [], tenantKeys: ["tenantId"] }',
  types: 'types: { UserId: "app.UserId" }',
  outside: 'outside: [{ matches: /^Mailer\\.send$/, port: "app.Mailer" }]',
  libraries: "libraries: /^(?:zod|date-fns)(?:\\/|$)/",
  database: "database: /^(?:pg|drizzle-orm)(?:\\/|$)/",
  jobs: 'jobs: { starts: [], classes: { nightly: { mode: "side-by-side" } } }',
  adapter: 'adapter: async () => (await import("./adapter.ts")).APP',
};

const REQUIRED = [
  "procedures",
  "permits",
  "types",
  "outside",
  "libraries",
  "database",
  "jobs",
] as const satisfies readonly (keyof ToolConfig)[];

const SERVICE = /^[a-z]\w*(?:\.\w+)+$/;

const KINDS: ReadonlySet<string> = new Set(["cron", "producer", "consumer", "sync"]);

/** With `g` a pattern remembers where it was, and every second call would be missed. */
const patternProblem = (pattern: RegExp | string | undefined): string | undefined => {
  if (pattern instanceof RegExp === false) return "is no pattern";

  return pattern.global || pattern.sticky ? "may not have the flag g or y" : undefined;
};

const isList = (value: readonly string[] | undefined): boolean => Array.isArray(value);

type Wrong = (field: keyof ToolConfig, text: string) => void;

function checkOutside({ outside }: ToolConfig, wrong: Wrong): void {
  if (Array.isArray(outside) === false) return;

  for (const [at, { matches, port }] of outside.entries()) {
    const problem = patternProblem(matches);

    if (problem !== undefined) wrong("outside", `\`outside[${at}].matches\` ${problem}`);

    if (SERVICE.test(String(port)) === false)
      wrong("outside", `\`outside[${at}].port\` is no name of a service in Blood`);
  }
}

function checkNotGuards({ permits }: ToolConfig, wrong: Wrong): void {
  for (const [at, pattern] of (permits?.notGuards ?? []).entries()) {
    const problem = patternProblem(pattern);

    if (problem !== undefined) wrong("permits", `\`permits.notGuards[${at}]\` ${problem}`);
  }
}

function checkJobs({ jobs }: ToolConfig, wrong: Wrong): void {
  if (jobs === undefined) return;

  if (Array.isArray(jobs.starts) === false || jobs.classes === undefined) {
    wrong("jobs", "`jobs` needs `starts` and `classes`, also when both are empty");

    return;
  }

  for (const [at, { matches, kind }] of jobs.starts.entries()) {
    const problem = patternProblem(matches);

    if (problem !== undefined) wrong("jobs", `\`jobs.starts[${at}].matches\` ${problem}`);

    if (KINDS.has(kind) === false)
      wrong("jobs", `\`jobs.starts[${at}].kind\` is one of ${[...KINDS].join(", ")}`);
  }

  for (const [name, job] of Object.entries(jobs.classes)) {
    if (job.mode === "side-by-side") continue;

    if (job.mode !== "durable")
      wrong("jobs", `\`jobs.classes["${name}"].mode\` is side-by-side or durable`);
    else if ([job.idempotencyKey, job.lease ?? job.timeout].some((one) => (one ?? "") === ""))
      wrong(
        "jobs",
        `\`jobs.classes["${name}"]\` is durable and needs idempotencyKey, and lease or timeout`,
      );
  }
}

/** `where` is the file, for the message. All problems at once, so that one read is enough to repair them. */
export function checkedConfig(config: ToolConfig, where: string): ToolConfig {
  const problems: string[] = [];

  const wrong: Wrong = (field, text) => {
    problems.push(`${where}: ${text}. Write it like: ${EXAMPLES[field]}`);
  };

  for (const field of Object.keys(config))
    if (Object.hasOwn(EXAMPLES, field) === false)
      problems.push(
        `${where}: nothing reads \`${field}\`. There is: ${Object.keys(EXAMPLES).join(", ")}`,
      );

  for (const field of REQUIRED)
    if (config[field] === undefined) wrong(field, `\`${field}\` is not there`);

  const { procedures, permits, libraries, database } = config;

  if (
    procedures !== undefined &&
    (isList(procedures.middleware) && isList(procedures.handler)) === false
  )
    wrong("procedures", "`procedures` needs the lists `middleware` and `handler`");
  else if (procedures !== undefined && procedures.handler.length === 0)
    wrong("procedures", "`procedures.handler` is empty, so no procedure would be found");

  if (procedures !== undefined && (procedures.roots?.length ?? 0) === 0)
    wrong(
      "procedures",
      "`procedures.roots` is empty: without the names a procedure starts with, every `.handler(` counts",
    );

  if (
    permits !== undefined &&
    (Array.isArray(permits.guards) && isList(permits.tenantKeys)) === false
  )
    wrong("permits", "`permits` needs the lists `guards` and `tenantKeys`");

  for (const [field, pattern] of [
    ["libraries", libraries],
    ["database", database],
  ] as const) {
    const problem = pattern === undefined ? undefined : patternProblem(pattern);

    if (problem !== undefined) wrong(field, `\`${field}\` ${problem}`);
  }

  checkNotGuards(config, wrong);
  checkOutside(config, wrong);
  checkJobs(config, wrong);

  if (problems.length > 0) throw new WrongConfig(problems.join("\n"));

  return config;
}

export async function readConfig(path: string): Promise<ToolConfig> {
  if (existsSync(path) === false)
    throw new WrongConfig(
      `${path} is not there. It says what the tool has to know of a repository: write it, or name it with --config <file>`,
    );
  const loaded: { readonly default?: ToolConfig } = await import(path);

  if (loaded.default === undefined)
    throw new WrongConfig(`${path} gives nothing: write \`export default defineConfig({ … })\``);

  return checkedConfig(loaded.default, path);
}
