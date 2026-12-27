import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * The Blood compiler version this toolkit targets.
 * Override the binary path with `BLOOD_BIN` or `BLOOD`, or put `blood` on `PATH`.
 */
export const BLOOD_VERSION = "0.0.25";

const fromEnv = (): string | undefined => {
  const configured = process.env["BLOOD_BIN"] ?? process.env["BLOOD"];

  return configured !== undefined && configured !== "" ? configured : undefined;
};

const cached = (): string => join(homedir(), `.cache/blood-exp/blood-${BLOOD_VERSION}/blood`);

/** Resolved Blood binary path (`BLOOD_BIN`, `BLOOD`, `PATH`, or default local cache). */
export const BLOOD =
  fromEnv() ?? (existsSync(cached()) ? cached() : (Bun.which("blood") ?? "blood"));
