import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** Self-contained isolated local Postgres cluster for `capture/tests`. */

export const PORT = String(55793 + (process.pid % 1000));

const INITDB = [
  Bun.which("initdb"),
  "/usr/lib/postgresql/16/bin/initdb",
  "/opt/homebrew/opt/postgresql@16/bin/initdb",
].find((path): path is string => path !== null && path !== undefined && existsSync(path));

let startedUrl: string | undefined;

function pg(command: string, ...args: readonly string[]): void {
  if (INITDB === undefined) throw new Error("PostgreSQL (`initdb`) is not installed");
  const done = Bun.spawnSync([join(dirname(INITDB), command), ...args], { stderr: "pipe" });

  if (done.success === false) throw new Error(`${command}: ${done.stderr.toString()}`);
}

/** Starts an isolated localhost Postgres instance once per test process and returns its URL. */
export function clusterUrl(): string {
  if (startedUrl !== undefined) return startedUrl;

  const home = mkdtempSync(join(tmpdir(), "t2b-capture-pg-"));
  const data = join(home, "data");

  pg("initdb", "-D", data, "-U", "postgres", "-A", "trust", "--no-sync");
  pg(
    "pg_ctl",
    "-D",
    data,
    "-w",
    "-l",
    join(home, "server.log"),
    "-o",
    `-k ${home} -h 127.0.0.1 -p ${PORT}`,
    "start",
  );

  const cleanup = () => {
    try {
      pg("pg_ctl", "-D", data, "-m", "immediate", "stop");
    } catch {
      // Already stopped.
    }
    rmSync(home, { recursive: true, force: true });
  };

  process.on("exit", cleanup);

  startedUrl = `postgres://postgres@127.0.0.1:${PORT}/postgres`;

  return startedUrl;
}
