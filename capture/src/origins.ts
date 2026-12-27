import type { Parameter } from "./statement.ts";
import { branches, columnsIn, isBranch, relationsIn, type Tree } from "./tree.ts";

/**
 * Where the value of a parameter comes from, as far as a run can say. A run only has values: a constant of
 * the source and an input that was the same each time look alike, and that is said and not guessed.
 */

export type Origin =
  | "tenant"
  | "person"
  | "membership"
  /** An id that was in no row and no input before: the program made it. */
  | "made"
  /** One value in every request: a constant of the source, or an input that nobody varied. */
  | "always the same"
  | "input";

export interface Target {
  readonly table: string;
  readonly column: string;
  /** Compared with the column, or written into it. */
  readonly use: "compared" | "written";
}

export interface Source {
  /** Its number in the captured text. */
  readonly number: number;
  readonly target: Target | undefined;
  readonly origin: Origin;
}

/** Who asked, with values that stand for nothing else in the made-up rows. */
export interface Asker {
  readonly tenant: string;
  readonly person: string;
  readonly membership: string;
}

const numberOf = (tree: Tree | undefined): number | undefined => {
  const reference = isBranch(tree) ? tree["ParamRef"] : undefined;

  return isBranch(reference) ? Number(reference["number"]) : undefined;
};

const list = (tree: Tree | undefined): readonly Tree[] => (Array.isArray(tree) ? tree : []);

/** What each parameter is compared with or goes into. */
export function targetsIn(tree: Tree): ReadonlyMap<number, Target> {
  const found = new Map<number, Target>();
  const relations = relationsIn(tree);

  const add = (value: Tree | undefined, target: Target | undefined) => {
    const number = numberOf(value);

    if (number !== undefined && target !== undefined && found.has(number) === false)
      found.set(number, target);
  };

  const comparedWith = (side: Tree | undefined): Target | undefined => {
    const [column] = side === undefined ? [] : columnsIn(side);

    if (column === undefined) return undefined;
    const relation = relations.find(({ alias }) => alias === column.alias) ?? relations[0];

    return relation && { table: relation.table, column: column.name, use: "compared" };
  };

  for (const [branch] of branches(tree)) {
    const { A_Expr: compared, InsertStmt: insert, UpdateStmt: update } = branch;

    if (isBranch(compared)) {
      add(compared["rexpr"], comparedWith(compared["lexpr"]));
      add(compared["lexpr"], comparedWith(compared["rexpr"]));
    }

    if (isBranch(insert)) {
      const { relation, cols, selectStmt } = insert;
      const table = isBranch(relation) ? String(relation["relname"]) : "";
      const select = isBranch(selectStmt) ? selectStmt["SelectStmt"] : undefined;
      const names = list(cols).map(nameOf);

      for (const row of list(isBranch(select) ? select["valuesLists"] : undefined)) {
        const items = isBranch(row) && isBranch(row["List"]) ? row["List"]["items"] : undefined;

        for (const [index, value] of list(items).entries())
          add(value, { table, column: names[index] ?? "", use: "written" });
      }

      const conflict = insert["onConflictClause"];

      for (const one of list(isBranch(conflict) ? conflict["targetList"] : undefined))
        add(valueOf(one), { table, column: nameOf(one), use: "written" });
    }

    if (isBranch(update)) {
      const { relation, targetList } = update;
      const table = isBranch(relation) ? String(relation["relname"]) : "";

      for (const one of list(targetList))
        add(valueOf(one), { table, column: nameOf(one), use: "written" });
    }
  }

  return found;
}

export const nameOf = (tree: Tree): string => {
  const target = isBranch(tree) ? tree["ResTarget"] : undefined;

  return isBranch(target) ? String(target["name"]) : "";
};

export const valueOf = (tree: Tree): Tree | undefined => {
  const target = isBranch(tree) ? tree["ResTarget"] : undefined;

  return isBranch(target) ? target["val"] : undefined;
};

/** `seen` has the parameters of every request that sent this text. `isMade` says of an id that nobody had it. */
export function sourcesOf(
  tree: Tree,
  seen: readonly (readonly Parameter[])[],
  asker: Asker,
  isMade: (value: string) => boolean,
): readonly Source[] {
  const targets = targetsIn(tree);
  const count = Math.max(0, ...seen.map((values) => values.length));

  return Array.from({ length: count }, (_, index): Source => {
    const values = seen.map((one) => one[index] ?? null);
    const target = targets.get(index + 1);
    const isAlways = (value: string) => values.every((one) => one === value);
    const column = target?.column ?? "";

    const origin = (): Origin => {
      if (isAlways(asker.tenant)) return "tenant";

      if (isAlways(asker.person)) return "person";

      // Somebody can also ask about their own membership: then only a column that says who did it counts.
      if (isAlways(asker.membership) && /_by_membership_id$|actor/u.test(column))
        return "membership";

      if (
        column === "id" &&
        target?.use === "written" &&
        values.every((one) => one !== null && isMade(one))
      )
        return "made";

      return values.length > 1 && new Set(values).size === 1 ? "always the same" : "input";
    };

    return { number: index + 1, target, origin: origin() };
  });
}
