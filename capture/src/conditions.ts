import {
  at,
  branches,
  type Branch,
  type Column,
  columnsIn,
  isBranch,
  type Path,
  printed,
  type Printed,
  relationsIn,
  type Tree,
  treeOf,
  withAt,
} from "./tree.ts";

/**
 * Every condition of a statement, each with the statement that lacks it. When no input gives other rows
 * without a condition, nothing shows that it matters, and a Blood that forgets it would look the same.
 */

export interface Condition {
  readonly kind: "where" | "on" | "limit" | "lock";
  /** The condition as SQL, with the numbers of the parameters that the statement has. */
  readonly text: string;
  readonly without: Printed;
  /** The columns in it, with the table that each is of. */
  readonly columns: readonly (Column & { readonly table: string })[];
  /** `column = value`: at most one row when such columns are a unique key. */
  readonly isEqual: boolean;
  /** The query that it stands in, by the way to it: conditions with the same one hold together. */
  readonly query: string;
  /** The place of the row that it is about, `alias.ctid` of all rows that its query finds. */
  readonly rowsOf: (alias: string) => Promise<Printed>;
}

const TRUE: Tree = { A_Const: { boolval: { boolval: true } } };

const CLAUSES = [
  ["whereClause", "where"],
  ["havingClause", "where"],
  ["quals", "on"],
] as const;

/** `a and (b and c)` are three; an `or` is one, for without one side of it more is not less. */
function partsOf(tree: Tree, path: Path): readonly Path[] {
  const bool = isBranch(tree) ? tree["BoolExpr"] : undefined;
  const args = isBranch(bool) && bool["boolop"] === "AND_EXPR" ? bool["args"] : undefined;

  return Array.isArray(args)
    ? args.flatMap((one: Tree, index) => partsOf(one, [...path, "BoolExpr", "args", index]))
    : [path];
}

const STATEMENT = /^(?:Select|Insert|Update|Delete)Stmt$/u;

const isValue = (tree: Tree | undefined) =>
  isBranch(tree) && (tree["ParamRef"] !== undefined || tree["A_Const"] !== undefined);

function isEquality(condition: Tree): boolean {
  const own = isBranch(condition) ? condition["A_Expr"] : undefined;

  return (
    isBranch(own) &&
    own["kind"] === "AEXPR_OP" &&
    JSON.stringify(own["name"]).includes('"="') &&
    (isValue(own["lexpr"]) || isValue(own["rexpr"]))
  );
}

const textOf = async (condition: Tree): Promise<string> => {
  const { text, numbers } = await printed({
    SelectStmt: { targetList: [{ ResTarget: { val: condition } }], op: "SETOP_NONE" },
  });

  return text
    .replace(/^\s*select\s+/iu, "")
    .replaceAll(/\s+/gu, " ")
    .replaceAll(/\$(\d+)/gu, (_, number) => `$${numbers[Number(number) - 1]}`);
};

const ctidOf = (alias: string): Tree => ({
  ResTarget: {
    name: "place",
    val: {
      TypeCast: {
        arg: { ColumnRef: { fields: [{ String: { sval: alias } }, { String: { sval: "ctid" } }] } },
        typeName: { names: [{ String: { sval: "text" } }], typemod: -1 },
      },
    },
  },
});

/** The rows that a statement finds, as a select of its own: what it changes, groups or cuts is left out. */
function finding(statement: Branch, alias: string): Tree {
  const { fromClause, usingClause, relation, whereClause } = statement;
  const target: readonly Tree[] = isBranch(relation) ? [{ RangeVar: relation }] : [];

  const others = [fromClause, usingClause].flatMap((one): readonly Tree[] =>
    Array.isArray(one) ? one : [],
  );

  // Without a WHERE every row of it is one that it finds.
  const where: Tree = whereClause ?? TRUE;

  return {
    SelectStmt: {
      targetList: [ctidOf(alias)],
      fromClause: [...target, ...others],
      whereClause: where,
      limitOption: "LIMIT_OPTION_DEFAULT",
      op: "SETOP_NONE",
    },
  };
}

export interface Taken {
  /** The statement itself, printed again: it has to do what the text does, or nothing here counts. */
  readonly whole: Printed;
  readonly conditions: readonly Condition[];
}

export async function conditionsOf(text: string): Promise<Taken> {
  const tree = await treeOf(text);
  const relations = relationsIn(tree);
  const found: { kind: Condition["kind"]; path: Path; changed: Tree }[] = [];

  for (const [branch, path] of branches(tree)) {
    for (const [clause, kind] of CLAUSES) {
      const own = branch[clause];

      if (own === undefined) continue;

      for (const part of partsOf(own, [...path, clause]))
        found.push({ kind, path: part, changed: withAt(tree, part, TRUE) });
    }

    const { limitCount, lockingClause } = branch;

    if (limitCount !== undefined) {
      const own = [...path, "limitCount"];
      const option = [...path, "limitOption"];

      found.push({
        kind: "limit",
        path: own,
        changed: withAt(withAt(tree, own, undefined), option, "LIMIT_OPTION_DEFAULT"),
      });
    }

    if (lockingClause !== undefined) {
      const own = [...path, "lockingClause"];
      found.push({ kind: "lock", path: own, changed: withAt(tree, own, undefined) });
    }
  }

  const conditions = await Promise.all(
    found.map(async ({ kind, path, changed }): Promise<Condition> => {
      const condition = at(tree, path) ?? null;
      const isOfRows = kind === "where" || kind === "on";
      const query = path.slice(0, path.findLastIndex((step) => STATEMENT.test(String(step))) + 1);
      const statement = at(tree, query);

      const columns = columnsIn(condition).flatMap((column) => {
        const { alias } = column;

        const relation =
          relations.find((one) => one.alias === alias) ??
          (alias === undefined && relations.length === 1 ? relations[0] : undefined);

        return relation === undefined
          ? []
          : [{ ...column, table: relation.table, alias: relation.alias }];
      });

      const said = kind === "limit" ? `limit ${await textOf(condition)}` : "for update";

      return {
        kind,
        text: isOfRows ? await textOf(condition) : said,
        without: await printed(changed),
        columns: isOfRows ? columns : [],
        isEqual: isEquality(condition),
        query: query.join("."),
        rowsOf: (alias) => printed(finding(isBranch(statement) ? statement : {}, alias)),
      };
    }),
  );

  return { whole: await printed(tree), conditions };
}
