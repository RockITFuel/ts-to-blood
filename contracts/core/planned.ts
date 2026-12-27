import type { BloodType } from "./blood-type.ts";

/** What planning a schema gives: its Blood type, or everything that stands in the way of one. */

export type Side = "input" | "output" | "error";

export interface Problem {
  readonly field: string;
  readonly reason: string;
  readonly detail: string;
}

/** Every problem is collected, so one run says all that stands in the way of a procedure. */
export interface Planned {
  readonly type: BloodType | undefined;
  readonly problems: readonly Problem[];
}

export const planned = (type: BloodType): Planned => ({ type, problems: [] });

export const refuse = (reason: string, detail = ""): Planned => ({
  type: undefined,
  problems: [{ field: "", reason, detail }],
});

export const under = (prefix: string, problems: readonly Problem[]) =>
  problems.map((problem) => ({
    ...problem,
    field:
      problem.field === "" || problem.field.startsWith("[") || prefix === ""
        ? `${prefix}${problem.field}`
        : `${prefix}.${problem.field}`,
  }));
