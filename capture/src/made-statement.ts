import { type Source } from "./origins.ts";
import { type Branch, isBranch, mapped, relationsIn, textOfTree, type Tree } from "./tree.ts";

/**
 * A statement for Blood out of the SQL that TypeScript sent. The permit gives the tenant as `$1`, every
 * table is held to it, and a key that is written takes its value from the row that it points at. Each of
 * these asks more than TypeScript does, so each is written down: a person has to see it.
 */

export interface TableFacts {
  readonly columns: Readonly<Record<string, { readonly type: string; readonly notNull: boolean }>>;
  readonly keys: readonly {
    readonly parent: string;
    readonly columns: readonly string[];
    readonly parentColumns: readonly string[];
  }[];
}

export type FactsOf = (table: string) => TableFacts | undefined;

/** The names of `sql_proof`: a row, rows, nothing back. */
export type Answer = "One" | "Rows" | "Done";

export interface MadeStatement {
  readonly sql: string;
  /** For `$1`, `$2` ..: the parameter of the captured text. The first is the tenant, wherever it stood. */
  readonly from: readonly (number | "tenant")[];
  readonly answer: Answer;
  readonly table: string;
  readonly made: readonly number[];
  readonly users: readonly number[];
  readonly memberships: readonly number[];
  /** What it asks and TypeScript does not. */
  readonly asksMore: readonly string[];
}

const TENANT = 1;

const list = (tree: Tree | undefined): readonly Tree[] => (Array.isArray(tree) ? tree : []);

const parameter = (number: number): Tree => ({ ParamRef: { number } });

const column = (alias: string, name: string): Tree => ({
  ColumnRef: { fields: [{ String: { sval: alias } }, { String: { sval: name } }] },
});

const equal = (one: Tree, other: Tree): Tree => ({
  A_Expr: { kind: "AEXPR_OP", name: [{ String: { sval: "=" } }], lexpr: one, rexpr: other },
});

const both = (one: Tree | undefined, other: Tree): Tree =>
  one === undefined ? other : { BoolExpr: { boolop: "AND_EXPR", args: [one, other] } };

const table = (relname: string, aliasname: string): Tree => ({
  RangeVar: { relname, inh: true, relpersistence: "p", alias: { aliasname } },
});

const cast = (value: Tree, type: string): Tree => ({
  TypeCast: {
    arg: value,
    typeName: { names: [{ String: { sval: SHORT.get(type) ?? type } }], typemod: -1 },
  },
});

/** A name of two words is no name in the tree of Postgres. */
const SHORT = new Map([
  ["timestamp with time zone", "timestamptz"],
  ["time without time zone", "time"],
  ["integer", "int4"],
  ["bigint", "int8"],
  ["smallint", "int2"],
  ["boolean", "bool"],
  ["double precision", "float8"],
  ["real", "float4"],
]);

/** The conditions on a tenant that hold for a query, so that none is added twice. */
const heldIn = (condition: Tree | undefined): ReadonlySet<string> => {
  const found = new Set<string>();

  const read = (tree: Tree | undefined): void => {
    if (isBranch(tree) === false) return;
    const { BoolExpr: bool, A_Expr: compared } = tree;

    if (isBranch(bool) && bool["boolop"] === "AND_EXPR")
      for (const one of list(bool["args"])) read(one);

    if (isBranch(compared) === false) return;
    const text = JSON.stringify(compared);
    const [, alias] = /"sval":"([^"]+)"\}\},\{"String":\{"sval":"tenant_id"/u.exec(text) ?? [];

    if (alias !== undefined && /"ParamRef":\{"number":1[,}]/u.test(text)) found.add(alias);
  };

  read(condition);

  return found;
};

interface Work {
  readonly factsOf: FactsOf;
  readonly asksMore: string[];
}

/** Holds each table of one FROM to the tenant: beside a LEFT JOIN in its ON, and else in the WHERE. */
function heldTo(work: Work, from: readonly Tree[], where: Tree | undefined) {
  const held = heldIn(where);
  let condition = where;

  const conditionOn = (range: Tree): Tree | undefined => {
    const [relation] = relationsIn(range);

    if (relation === undefined || held.has(relation.alias)) return undefined;

    if (work.factsOf(relation.table)?.columns["tenant_id"] === undefined) return undefined;
    work.asksMore.push(`${relation.alias}.tenant_id = $1`);

    return equal(column(relation.alias, "tenant_id"), parameter(TENANT));
  };

  const read = (item: Tree, isOptional: boolean): Tree => {
    const join = isBranch(item) ? item["JoinExpr"] : undefined;

    if (isBranch(join)) {
      const { larg = null, rarg = null, quals } = join;
      const isLeft = join["jointype"] === "JOIN_LEFT";
      const own = isLeft ? conditionOn(rarg) : undefined;

      return {
        JoinExpr: {
          ...join,
          larg: read(larg, isOptional),
          rarg: isLeft ? rarg : read(rarg, isOptional),
          quals: own === undefined ? (quals ?? null) : both(quals, own),
        },
      };
    }

    const own = isOptional ? undefined : conditionOn(item);

    if (own !== undefined) condition = both(condition, own);

    return item;
  };

  return { from: from.map((item) => read(item, false)), where: () => condition };
}

/** Every query inside the statement is held as well: a row that only an `exists` looks at tells something too. */
function heldInside(work: Work, tree: Tree): Tree {
  return mapped(tree, (branch) => {
    const { SubLink: link } = branch;
    const inner = isBranch(link) ? link["subselect"] : undefined;
    const select = isBranch(inner) ? inner["SelectStmt"] : undefined;

    if (isBranch(link) === false || isBranch(select) === false) return undefined;
    const { from, where } = heldTo(work, list(select["fromClause"]), select["whereClause"]);
    const condition = where();
    const held: Branch = { ...select, fromClause: from };

    return {
      SubLink: {
        ...link,
        subselect: {
          SelectStmt:
            condition === undefined ? held : { ...held, whereClause: heldInside(work, condition) },
        },
      },
    };
  });
}

/**
 * `id` alone is no longer one column when the tenant stands beside it. In a query with one table a bare name is
 * of that table; the target of an INSERT is the only one that its RETURNING sees.
 */
function qualified(tree: Tree): Tree {
  return mapped(tree, (branch) => {
    for (const kind of ["SelectStmt", "UpdateStmt", "DeleteStmt"]) {
      const own = branch[kind];

      if (isBranch(own) === false) continue;
      const relation = own["relation"];
      const target: readonly Tree[] = isBranch(relation) ? [{ RangeVar: relation }] : [];
      const ranges = [...target, ...list(own["fromClause"])].flatMap(relationsIn);
      const [only, ...more] = ranges;

      if (only === undefined || more.length > 0) return undefined;

      const parts = Object.entries(own).map(
        ([key, value]) => [key, withAlias(value, only.alias)] as const,
      );

      return { [kind]: Object.fromEntries(parts) };
    }

    return undefined;
  });
}

const withAlias = (tree: Tree, alias: string): Tree =>
  mapped(tree, (branch) => {
    const { ColumnRef: found, SubLink: link } = branch;

    // A query inside has tables of its own.
    if (link !== undefined) return branch;
    const fields = isBranch(found) ? list(found["fields"]) : [];

    return fields.length === 1
      ? { ColumnRef: { fields: [{ String: { sval: alias } }, ...fields] } }
      : undefined;
  });

/** The key by which a column points at one row of another table, with the tenant of it when that is a part. */
function parentOf(facts: TableFacts | undefined, name: string) {
  const key = facts?.keys.find(
    ({ columns }) =>
      columns.includes(name) && columns.every((one) => one === name || one === "tenant_id"),
  );

  const at = key?.columns.indexOf(name) ?? -1;

  return key === undefined
    ? undefined
    : { parent: key.parent, column: key.parentColumns[at] ?? "id" };
}

/** The row of another table that a written key points at. */
interface Joined {
  readonly alias: string;
  readonly on: Tree;
  readonly parent: string;
  /** The key can be empty, and then there is no such row. */
  readonly isOptional: boolean;
}

export interface Captured {
  readonly tree: Tree;
  readonly sources: readonly Source[];
}

/** Without `isWhole` only the numbers change, and what the text itself lacks stays away. */
export async function madeStatement(
  { tree, sources }: Captured,
  factsOf: FactsOf,
  isWhole: boolean,
): Promise<MadeStatement | string> {
  const asksMore: string[] = [];
  const work: Work = { factsOf, asksMore };
  const from: (number | "tenant")[] = ["tenant"];
  const numbers = new Map<number, number>();

  for (const { number, origin } of sources) {
    if (origin === "tenant") numbers.set(number, TENANT);
    else {
      from.push(number);
      numbers.set(number, from.length);
    }
  }

  const renumbered = mapped(tree, (branch) => {
    const reference = branch["ParamRef"];

    return isBranch(reference)
      ? parameter(numbers.get(Number(reference["number"])) ?? 0)
      : undefined;
  });

  const named = qualified(renumbered);
  const root = isBranch(named) ? list(named["stmts"])[0] : undefined;
  const statement = isBranch(root) ? root["stmt"] : undefined;

  if (isBranch(statement) === false) return "it is no single statement";
  const [kind = ""] = Object.keys(statement);
  const own = statement[kind];

  if (isBranch(own) === false) return "it is no single statement";
  const [about] = relationsIn(statement);
  const target = isBranch(own["relation"]) ? String(own["relation"]["relname"]) : about?.table;

  if (target === undefined) return "it is about no table";
  const facts = factsOf(target);

  const numberIn = (name: string) =>
    sources.flatMap(({ origin, number }) => (origin === name ? [numbers.get(number) ?? 0] : []));

  const finish = async (whole: Tree, answer: Answer): Promise<MadeStatement> => ({
    sql: await textOfTree(whole),
    from,
    answer,
    table: target,
    asksMore,
    made: numberIn("made"),
    users: numberIn("person"),
    memberships: numberIn("membership"),
  });

  // Which of the two it is hangs on the version of the parser.
  const returns = own["returningList"] !== undefined || own["returningClause"] !== undefined;
  const isSelect = kind === "SelectStmt";
  const answerOfWrite: Answer = returns ? "One" : "Done";
  // A total is one row by itself. For a key the order costs nothing, and the prover need not know it.
  const isOne = isTotal(own);

  if (isWhole === false) return finish(statement, isSelect ? "Rows" : answerOfWrite);

  if (isSelect) {
    const { from: ranges, where } = heldTo(work, list(own["fromClause"]), own["whereClause"]);
    const condition = heldInside(work, both(where(), equal(column("t0", "id"), parameter(TENANT))));
    const pages = [...pageOf(own, isOne)];

    return finish(
      {
        SelectStmt: {
          ...own,
          ...Object.fromEntries(pages),
          fromClause: [...ranges, table("tenant", "t0")],
          whereClause: condition,
          lockingClause: lockedOnly(own["lockingClause"], ranges),
        },
      },
      "Rows",
    );
  }

  // A key that a write fills in takes its value from the row it points at.
  const joined: Joined[] = [];
  const conditions: Tree[] = [equal(column("t0", "id"), parameter(TENANT))];

  const written = (name: string, value: Tree): Tree => {
    const reference = isBranch(value) ? value["ParamRef"] : undefined;

    if (isBranch(reference) === false) return value;
    const number = Number(reference["number"]);
    const type = facts?.columns[name]?.type ?? "text";

    if (number === TENANT)
      return name === "tenant_id" || name === "id" ? column("t0", "id") : value;
    const parent = parentOf(facts, name);
    const isFromPermit = [...numberIn("person"), ...numberIn("membership")].includes(number);

    if (parent === undefined || isFromPermit) return cast(value, type);
    const alias = `k${joined.length + 1}`;
    const isHeld = factsOf(parent.parent)?.columns["tenant_id"] !== undefined;
    const same = equal(column(alias, parent.column), parameter(number));

    const on = isHeld ? both(same, equal(column(alias, "tenant_id"), parameter(TENANT))) : same;

    asksMore.push(`${name} points at a ${parent.parent} of the tenant`);
    joined.push({
      alias,
      on,
      parent: parent.parent,
      isOptional: facts?.columns[name]?.notNull !== true,
    });

    return column(alias, parent.column);
  };

  const ranges = (): Tree =>
    joined.reduce<Tree>(
      (larg, { alias, on, parent, isOptional }) => ({
        JoinExpr: {
          jointype: isOptional ? "JOIN_LEFT" : "JOIN_INNER",
          larg,
          rarg: table(parent, alias),
          quals: on,
        },
      }),
      table("tenant", "t0"),
    );

  if (kind === "InsertStmt") {
    const select = isBranch(own["selectStmt"]) ? own["selectStmt"]["SelectStmt"] : undefined;
    const rows = list(isBranch(select) ? select["valuesLists"] : undefined);
    const [first] = rows;
    const items = isBranch(first) && isBranch(first["List"]) ? list(first["List"]["items"]) : [];

    if (rows.length !== 1)
      return `an INSERT of ${rows.length} rows, where the number of rows is an input`;

    const cells = list(own["cols"]).flatMap((name, index) => {
      const value = items[index] ?? null;

      const said =
        isBranch(name) && isBranch(name["ResTarget"]) ? String(name["ResTarget"]["name"]) : "";

      return isBranch(value) && value["SetToDefault"] !== undefined ? [] : [{ name, said, value }];
    });

    const values = cells.map(({ said, value }): Tree => ({
      ResTarget: { val: written(said, value) },
    }));

    const conflict = own["onConflictClause"];
    const targetName = isBranch(own["relation"]) ? String(own["relation"]["relname"]) : "";
    const isUpdate = isBranch(conflict) && conflict["action"] === "ONCONFLICT_UPDATE";

    if (isUpdate) asksMore.push(`the row that is there already has ${targetName}.tenant_id = $1`);

    const whole: Branch = {
      ...own,
      cols: cells.map(({ name }) => name),
      selectStmt: {
        SelectStmt: {
          targetList: values,
          fromClause: [ranges()],
          whereClause: conditions[0] ?? null,
          limitOption: "LIMIT_OPTION_DEFAULT",
          op: "SETOP_NONE",
        },
      },
    };

    return finish(
      {
        InsertStmt: isUpdate
          ? {
              ...whole,
              onConflictClause: {
                ...conflict,
                targetList: list(conflict["targetList"]).map((one) => typed(one, facts)),
                whereClause: equal(column(targetName, "tenant_id"), parameter(TENANT)),
              },
            }
          : whole,
      },
      answerOfWrite,
    );
  }

  const relation = own["relation"] ?? null;
  const range: Tree = { RangeVar: relation };
  const { where } = heldTo(work, [range], own["whereClause"]);

  const sets = list(own["targetList"]).map((one): Tree => {
    const set = isBranch(one) ? one["ResTarget"] : undefined;

    return isBranch(set)
      ? { ResTarget: { ...set, val: written(String(set["name"]), set["val"] ?? null) } }
      : one;
  });

  const condition = heldInside(work, both(where(), conditions[0] ?? null));

  if (kind === "UpdateStmt")
    return finish(
      {
        UpdateStmt: { ...own, targetList: sets, fromClause: [ranges()], whereClause: condition },
      },
      answerOfWrite,
    );

  return kind === "DeleteStmt"
    ? finish(
        { DeleteStmt: { ...own, usingClause: [ranges()], whereClause: condition } },
        answerOfWrite,
      )
    : `a ${kind}`;
}

const typed = (one: Tree, facts: TableFacts | undefined): Tree => {
  const set = isBranch(one) ? one["ResTarget"] : undefined;

  if (isBranch(set) === false) return one;
  const value = set["val"] ?? null;

  return isBranch(value) && value["ParamRef"] !== undefined
    ? {
        ResTarget: {
          ...set,
          val: cast(value, facts?.columns[String(set["name"])]?.type ?? "text"),
        },
      }
    : one;
};

/** `for update` may only lock what TypeScript locks, and not the tenant beside it. */
function lockedOnly(locking: Tree | undefined, ranges: readonly Tree[]): Tree {
  const names = ranges
    .flatMap(relationsIn)
    .map(({ alias }): Tree => ({ RangeVar: { relname: alias, inh: true, relpersistence: "p" } }));

  return list(locking).map((one) =>
    isBranch(one) && isBranch(one["LockingClause"])
      ? { LockingClause: { ...one["LockingClause"], lockedRels: names } }
      : one,
  );
}

const isTotal = (own: Branch): boolean =>
  /"sval":"(?:count|sum|max|min)"/u.test(JSON.stringify(own["targetList"] ?? null)) &&
  list(own["groupClause"]).length === 0;

/** The framework gives a list in pages of 500 at most, in an order that no two rows share. */
function* pageOf(own: Branch, isOne: boolean): Generator<readonly [string, Tree]> {
  if (isOne) return;
  const limit = own["limitCount"];

  if (own["sortClause"] === undefined) {
    const columns = list(own["targetList"]);

    yield [
      "sortClause",
      columns.map((_, index): Tree => ({
        SortBy: {
          node: { A_Const: { ival: { ival: index + 1 } } },
          sortby_dir: "SORTBY_DEFAULT",
          sortby_nulls: "SORTBY_NULLS_DEFAULT",
        },
      })),
    ];
  }

  const most: Tree = { A_Const: { ival: { ival: 500 } } };

  yield [
    "limitCount",
    limit === undefined
      ? most
      : {
          MinMaxExpr: { op: "IS_LEAST", args: [cast(limit, "bigint"), most] },
        },
  ];
  yield ["limitOption", "LIMIT_OPTION_COUNT"];
}
