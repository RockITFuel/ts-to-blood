import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { type DatabaseClass, wrapBuilders } from "./builders.ts";
import { type CaptureOptions, type Driver, wrapDriver } from "./driver.ts";
import { inOrder } from "./in-order.ts";
import { requireWholeStacks } from "./site.ts";

export interface InstallOptions {
  /** The top of the source. */
  readonly root: string;
  /** The folder, from the top, whose packages the program itself uses: the same `pg` and Drizzle. */
  readonly packagesOf: string;
  /** Modules and their classes that are databases, such as `drizzle-orm/pg-core` and `PgDatabase`. */
  readonly databases: readonly (readonly [module: string, name: string])[];
  readonly file: string;
}

/**
 * Wraps the driver and Drizzle of a program before it starts, from a preload: not one of its files
 * changes. Lines go to the file at once, for a server is stopped and never ends by itself.
 */
export async function install(options: InstallOptions): Promise<void> {
  const { root, packagesOf, databases, file } = options;
  requireWholeStacks();
  const from = createRequire(join(root, packagesOf, "package.json"));
  const driver: Driver = from("pg");
  const { prepareValue }: Pick<CaptureOptions, "prepareValue"> = from("pg/lib/utils");

  wrapDriver(driver, {
    root,
    prepareValue,
    write: (line) => appendFileSync(file, `${JSON.stringify(line)}\n`),
  });

  await inOrder(databases, async ([module, name]) => {
    const loaded: Readonly<Record<string, DatabaseClass>> = await import(
      Bun.resolveSync(module, join(root, packagesOf))
    );

    const found = loaded[name];

    if (found === undefined) throw new Error(`${module} has no ${name}`);
    wrapBuilders(found, root, (site, properties) =>
      appendFileSync(file, `${JSON.stringify({ kind: "selected", site, properties })}\n`),
    );
  });
}

/** A preload is a file, and gets no arguments: so one is written for each run. */
export const preloadText = (options: InstallOptions): string =>
  `import { install } from ${JSON.stringify(import.meta.path)};\nawait install(${JSON.stringify(options)});\n`;
