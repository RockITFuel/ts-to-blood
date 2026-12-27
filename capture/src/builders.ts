import { siteHere, withSite } from "./site.ts";

/**
 * Drizzle tells where a query starts, without a look at its version: every method that starts one
 * hands the `session` of its database on to the builder. For that one call the session is one that
 * writes the place into the text. Raw statements go through the same `prepareQuery`.
 */

const STARTS = [
  "select",
  "selectDistinct",
  "selectDistinctOn",
  "insert",
  "update",
  "delete",
  "execute",
  "with",
  "$count",
] as const;

interface PreparedText {
  readonly sql: string;
}

interface Session {
  prepareQuery(query: PreparedText, ...rest: readonly object[]): object;
}

interface StartsQueries {
  readonly session: Session;
}

type Start = (this: StartsQueries, ...given: object[]) => object;

/** Told what a selection is called, with the place of its query. */
export type Selects = (site: string, properties: readonly string[]) => void;

/** What `select({ … })` is given: a name for each column, or for a group of them. */
interface Selection {
  readonly [name: string]: Selection;
}

/** An argument of a method that starts a query, as it comes from the source that is captured. */
type Argument = Parameters<Start>[number];

/** `select({ … })` with an object written out; a column or a class of Drizzle has a prototype of its own. */
const isSelection = (value: Argument | undefined): value is Selection =>
  value instanceof Object && Object.getPrototypeOf(value) === Object.prototype;

const propertiesOf = (selection: Selection, before = ""): readonly string[] =>
  Object.entries(selection).flatMap(([name, value]) =>
    Object.getPrototypeOf(value) === Object.prototype
      ? propertiesOf(value, `${before}${name}.`)
      : [`${before}${name}`],
  );

/** A class of Drizzle whose objects are databases or transactions. */
export type DatabaseClass = { readonly prototype: object };

function marking(session: Session, site: string): Session {
  const marked: Session = Object.create(session);

  marked.prepareQuery = (query, ...rest) =>
    session.prepareQuery({ ...query, sql: withSite(query.sql, site) }, ...rest);

  return marked;
}

/** Gives back what takes it off again. */
export function wrapBuilders(
  { prototype }: DatabaseClass,
  root: string,
  selects?: Selects,
): () => void {
  const originals = new Map<string, PropertyDescriptor>();

  for (const name of STARTS) {
    const found = Object.getOwnPropertyDescriptor(prototype, name);

    if (found === undefined) continue;
    originals.set(name, found);
    const original: Start = found.value;

    const start: Start = function start(...given) {
      const site = siteHere(root);

      if (site === undefined) return original.apply(this, given);

      // `selectDistinctOn(on, fields)`: the fields come last.
      const selection = name.startsWith("select") ? given.at(-1) : undefined;

      if (isSelection(selection)) selects?.(site, propertiesOf(selection));

      const database: StartsQueries = Object.create(this, {
        session: { value: marking(this.session, site) },
      });

      return original.apply(database, given);
    };

    Object.defineProperty(prototype, name, { ...found, value: start });
  }

  return () => {
    for (const [name, original] of originals) Object.defineProperty(prototype, name, original);
  };
}
