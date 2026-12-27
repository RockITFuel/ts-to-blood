import type { AskedRight, Given, Guard, PermitKind, PermitModel } from "../model.ts";

/**
 * A made-up app without any part of the data that a right is for: a club with coaches and players. Who may do something hangs
 * on a role, and on whether something is the caller's own. It is only here to hold the general part to that.
 */

export interface ClubProof {
  /** Of each group one is enough. */
  readonly asked: readonly (readonly AskedRight[])[];
}

const roleOf = (given: Given | undefined): AskedRight | undefined =>
  given?.literal === undefined
    ? undefined
    : { ask: "role", action: `role:${given.literal}`, on: {} };

const guards: readonly Guard[] = [
  {
    // `router.use(withRole("coach"))`
    name: "withRole",
    file: "src/guards.ts",
    how: "refuses",
    refusedAs: "FORBIDDEN",
    gives: ([role]) => roleOf(role),
  },
  {
    // `ownOnly(caller, input.playerId)`
    name: "ownOnly",
    file: "src/guards.ts",
    how: "refuses",
    refusedAs: "NOT_FOUND",
    gives: ([, id]) =>
      id === undefined || id.text.startsWith("?") ? undefined : { ask: "own", on: { id: id.text } },
  },
  {
    // `if (!hasRole(caller, "coach")) throw …`
    name: "hasRole",
    file: "src/guards.ts",
    how: "answers",
    refusedAs: "FORBIDDEN",
    gives: ([, role]) => roleOf(role),
  },
  {
    // `verdict(caller, { role: "board" }).ok`
    name: "verdict",
    file: "src/guards.ts",
    how: "answers",
    yesIn: "ok",
    refusedAs: "FORBIDDEN",
    gives: ([, asked]) => roleOf(asked?.fields?.get("role")),
  },
  {
    name: "signedIn",
    file: "src/guards.ts",
    how: "refuses",
    is: "caller",
    refusedAs: "UNAUTHORIZED",
  },
];

const words = ({ ask, action, on }: AskedRight) =>
  [ask, action, ...Object.entries(on).map(([key, value]) => `${key} = ${value}`)]
    .filter((part) => part !== undefined)
    .join(" ");

const said = (groups: ClubProof["asked"]) => groups.map((group) => group.map(words).join(", or "));

const isRole = (group: readonly AskedRight[]) => group.length === 1 && group[0]?.ask === "role";

const permits: readonly PermitKind<ClubProof>[] = [
  {
    id: "role",
    blood: "club.Role",
    carries: ["role"],
    fails: ["club.Down"],
    fits: ({ asked }) => {
      const role = asked.find(isRole);
      const action = role?.[0]?.action;

      return action === undefined
        ? undefined
        : {
            action,
            about: () => [],
            uncovered: said(asked.filter((group) => group !== role)),
          };
    },
  },
  {
    id: "signed in",
    blood: "club.SignedIn",
    carries: ["own id"],
    fails: ["club.Down"],
    fits: ({ asked }) => ({ action: undefined, about: () => [], uncovered: said(asked) }),
  },
];

export const CLUB: PermitModel<ClubProof> = {
  claims: [
    { id: "role", words: "the role of the caller" },
    { id: "own id", words: "the caller's own id" },
  ],
  guards,
  permits,
  placeholder: "role:any",
  asked: ({ asked }) => said(asked),
  remarks: () => [],
  keyRemark: () => undefined,
  blood: {
    permit: (_kind, action) => `club.RolePermit<${action}>`,
    action: (name, key) => `pub struct ${name} {}\nimpl club.Named for ${name} { "${key}" }`,
    about: () => "",
  },
};
