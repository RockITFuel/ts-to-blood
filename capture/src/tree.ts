import { isObject } from "effect/Predicate";
import { parse } from "libpg-query";
import { deparse } from "pgsql-deparser";

/** SQL as the tree that Postgres itself makes of it, so nothing here guesses at a text. */

export type Tree = string | number | boolean | null | readonly Tree[] | Branch;

export interface Branch {
  readonly [key: string]: Tree;
}

export type Path = readonly (string | number)[];

export const isBranch = (tree: Tree | undefined): tree is Branch =>
  isObject(tree) && Array.isArray(tree) === false;

const isList = (tree: Tree | undefined): tree is readonly Tree[] => Array.isArray(tree);

export const treeOf = async (text: string): Promise<Tree> => {
  // The types of the package are of one version of Postgres; this reads the tree as plain data.
  const tree: Tree = JSON.parse(JSON.stringify(await parse(text)));

  return tree;
};

/** The numbers of the parameters start at 1 again, without those that nothing uses any more. */
export interface Printed {
  readonly text: string;
  /** For `$1`, `$2` ..: its number in the text that the tree came from. */
  readonly numbers: readonly number[];
}

export async function printed(tree: Tree): Promise<Printed> {
  const numbers: number[] = [];

  const renumbered = mapped(tree, (branch) => {
    const { ParamRef: reference } = branch;

    if (isBranch(reference) === false) return undefined;
    const number = Number(reference["number"]);

    if (numbers.includes(number) === false) numbers.push(number);

    return { ParamRef: { ...reference, number: numbers.indexOf(number) + 1 } };
  });

  return { text: await deparse(JSON.parse(JSON.stringify(renumbered))), numbers };
}

/** The tree as SQL, with the numbers of its parameters as they are. */
export const textOfTree = async (tree: Tree): Promise<string> =>
  deparse(JSON.parse(JSON.stringify(tree)));

/** Another tree, where `change` gives something else for a branch, and what is under the others. */
export function mapped(tree: Tree, change: (branch: Branch) => Tree | undefined): Tree {
  if (isList(tree)) return tree.map((one) => mapped(one, change));

  if (isBranch(tree) === false) return tree;

  return (
    change(tree) ??
    Object.fromEntries(Object.entries(tree).map(([key, inner]) => [key, mapped(inner, change)]))
  );
}

export function at(tree: Tree, path: Path): Tree | undefined {
  let found: Tree | undefined = tree;

  for (const step of path) {
    if (isList(found)) found = found[Number(step)];
    else if (isBranch(found)) found = found[step];
    else return undefined;
  }

  return found;
}

/** The tree with another value at a place, or without it when that is `undefined`. */
export function withAt(tree: Tree, [step, ...rest]: Path, value: Tree | undefined): Tree {
  if (step === undefined) return value ?? tree;

  if (isList(tree))
    return tree.map((one, index) => (index === step ? withAt(one, rest, value) : one));

  if (isBranch(tree) === false) return tree;

  if (rest.length === 0 && value === undefined)
    return Object.fromEntries(Object.entries(tree).filter(([key]) => key !== step));

  return { ...tree, [step]: withAt(tree[step] ?? null, rest, value) };
}

/** Every branch with the way to it, the outer ones first. */
export function* branches(tree: Tree, path: Path = []): Generator<readonly [Branch, Path]> {
  if (isList(tree))
    for (const [index, one] of tree.entries()) yield* branches(one, [...path, index]);

  if (isBranch(tree) === false) return;
  yield [tree, path];

  for (const [key, inner] of Object.entries(tree)) yield* branches(inner, [...path, key]);
}

export interface Relation {
  readonly table: string;
  /** What the columns of it are written behind. */
  readonly alias: string;
}

export const relationsIn = (tree: Tree): readonly Relation[] =>
  [...branches(tree)].flatMap(([{ RangeVar: found, relation }]) =>
    [found, relation].flatMap((one) => {
      if (isBranch(one) === false || one["relname"] === undefined) return [];
      const { alias } = one;
      const table = String(one["relname"]);

      return [{ table, alias: isBranch(alias) ? String(alias["aliasname"]) : table }];
    }),
  );

export interface Column {
  readonly alias: string | undefined;
  readonly name: string;
}

export const columnsIn = (tree: Tree): readonly Column[] =>
  [...branches(tree)].flatMap(([{ ColumnRef: found }]) => {
    const fields = isBranch(found) ? found["fields"] : undefined;

    if (isList(fields) === false) return [];

    const names = fields.flatMap((field) => {
      const text = isBranch(field) ? field["String"] : undefined;

      return isBranch(text) ? [String(text["sval"])] : [];
    });

    const name = names.at(-1);

    return name === undefined ? [] : [{ alias: names.at(-2), name }];
  });

const WRITES = ["InsertStmt", "UpdateStmt", "DeleteStmt", "MergeStmt"] as const;

/** The tables that a statement changes, also in a `with` before it. */
export const changedBy = (tree: Tree): readonly string[] => [
  ...new Set(
    [...branches(tree)].flatMap(([branch]) =>
      WRITES.flatMap((name) => {
        const { relation } = isBranch(branch[name]) ? branch[name] : {};

        return isBranch(relation) ? [String(relation["relname"])] : [];
      }),
    ),
  ),
];
