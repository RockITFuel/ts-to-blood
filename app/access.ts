import type { Finding } from "../cli/check/format.ts";
import { isTenantBound, rightsOf, type Procedure } from "./procedures.ts";

/**
 * Who may call each procedure, by the guards and the tenant keys of the config. Nothing here is a change of code: what opens
 * access is for a person, so each finding is a question.
 */

/** More than this of what the reader could not follow is not put in one line. */
const MOST_TOLD = 3;

export function accessFindings(
  procedures: readonly Procedure[],
  tenantKeys: readonly string[],
  verify: string,
  /** `path:line` of the calls of a procedure that the config gives a port: known, and no guard. */
  portsOf: (procedure: Procedure) => ReadonlySet<string>,
): readonly Finding[] {
  return procedures.flatMap((procedure): readonly Finding[] => {
    const { name, file, line, column, access } = procedure;
    const rights = rightsOf(procedure);
    const actions = [...new Set(rights.map(({ ask, action }) => action ?? ask))].join(", ");

    const ask = (
      code: string,
      who: string,
      missing: string | null,
      why: string,
      change: string,
    ): Finding => ({
      kind: "ask",
      code,
      layer: "access",
      about: name,
      file,
      line,
      column,
      missing,
      does: rights.length === 0 ? null : `asks ${actions}`,
      why,
      change,
      lookAt: null,
      verify,
      needs: [],
      who,
    });

    const ports = access.told.length === 0 ? undefined : portsOf(procedure);

    const told = access.told.filter(
      ({ kind, at }) => kind !== "call not followed" || ports?.has(at) === false,
    );

    const unread =
      told.length === 0
        ? []
        : [
            ask(
              "ACCESS_UNREAD",
              "not known",
              null,
              told
                .slice(0, MOST_TOLD)
                .map(({ words, at }) => `${words} (${at})`)
                .join("; "),
              "Say who may call this, or give the guard in `permits.guards` of the config what it asks.",
            ),
          ];

    if (rights.length === 0)
      return unread.length > 0
        ? unread
        : [
            ask(
              "ACCESS_NO_RIGHT",
              "whoever reaches the procedure",
              "a guard that asks a right",
              "No guard of the config asks a right on the way to this procedure.",
              "Say that everybody may, or name the guard in `permits.guards`.",
            ),
          ];

    if (tenantKeys.length === 0 || isTenantBound(procedure, tenantKeys)) return unread;

    return [
      ...unread,
      ask(
        "ACCESS_NO_TENANT",
        `everybody with ${actions}, whosever the data is`,
        `a right on ${tenantKeys.join(" or ")}`,
        "No right names whose data it is, so the role alone decides.",
        "Say that it is so on purpose, or find where TypeScript limits the rows.",
      ),
    ];
  });
}
