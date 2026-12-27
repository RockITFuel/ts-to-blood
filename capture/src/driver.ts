import type { QueryConfig, QueryResult } from "pg";
import { isFunction, isString } from "effect/Predicate";
import { siteHere, takeSite, withSite } from "./site.ts";
import type { Line, Parameter } from "./statement.ts";

/**
 * Writes down every statement at the one place that all of them pass: `query` of the client of `pg`.
 * Drizzle, raw SQL and the begin and commit of a transaction all come by here.
 */

type Given = QueryConfig | string;

type Heard = (error: (Error & { readonly code?: string }) | null, result?: QueryResult) => void;

/** What a query can be given: the driver makes a text of each. */
export type Value =
  | Date
  | Uint8Array
  | string
  | number
  | bigint
  | boolean
  | null
  | undefined
  | readonly Value[]
  | { readonly [key: string]: Value };

type Values = readonly Value[];

export type Rest = (Values | Heard | undefined)[];

export interface AsksPostgres {
  readonly processID?: number | null;
  query(given: Given, ...rest: Rest): Promise<QueryResult> | undefined;
}

export interface Driver {
  readonly Client: { readonly prototype: AsksPostgres };
  readonly Pool: { readonly prototype: AsksPostgres };
}

export interface CaptureOptions {
  /** The top of the source: a place outside it is no place. */
  readonly root: string;
  readonly write: (line: Line) => void;
  /** How the driver turns a value into what it sends: `prepareValue` of `pg/lib/utils`. */
  readonly prepareValue: (value: Value) => Buffer | string | null | undefined;
}

const textOf = (given: Given) => (isString(given) ? given : given.text);

/** A cursor or a stream sends itself, and is no plain set of settings that can be copied. */
const isOwnWay = (given: QueryConfig) => "submit" in given;

const withText = (given: Given, text: string): Given =>
  isString(given) ? text : { ...given, text };

const isHeard = (value: Values | Heard | undefined): value is Heard => isFunction(value);

const STARTS = /^\s*(?:begin|start\s+transaction)\b/iu;

const ENDS = /^\s*(?:commit|end|abort|rollback(?!\s+(?:work\s+|transaction\s+)?to\b))\b/iu;

const rowsOf = (result: QueryResult | undefined) => result?.rowCount ?? result?.rows?.length ?? 0;

export function wrapDriver({ Client, Pool }: Driver, options: CaptureOptions): () => void {
  const { root, write, prepareValue } = options;
  const clients = Client.prototype;
  const pools = Pool.prototype;
  const { query: ask } = clients;
  const { query: askPool } = pools;
  const transactions = new WeakMap<AsksPostgres, number>();
  let [order, started] = [0, 0];

  const sentAs = (value: Value): Parameter => {
    const sent = prepareValue(value);

    if (sent === null || sent === undefined) return null;

    return isString(sent) ? sent : `\\x${sent.toString("hex")}`;
  };

  clients.query = function query(given, ...rest) {
    const said = textOf(given);

    if (isString(said) === false) return ask.call(this, given, ...rest);
    const { text, site } = takeSite(said);
    const own = order;
    order += 1;

    if (STARTS.test(text)) {
      started += 1;
      transactions.set(this, started);
    }

    const values = rest.find(Array.isArray) ?? (isString(given) ? [] : given.values);

    write({
      kind: "sent",
      order: own,
      connection: this.processID ?? 0,
      transaction: transactions.get(this) ?? null,
      text,
      parameters: (values ?? []).map(sentAs),
      site: site ?? siteHere(root) ?? null,
    });

    if (ENDS.test(text)) transactions.delete(this);

    const heard: Heard = (error, result) =>
      write({
        kind: "answered",
        order: own,
        rows: rowsOf(result),
        ...(result?.fields !== undefined && {
          columns: result.fields.map(({ name }) => name),
          oids: result.fields.map(({ dataTypeID }) => dataTypeID),
        }),
        error: error === null ? null : (error.code ?? error.message),
      });

    const clean = isString(given) || isOwnWay(given) === false ? withText(given, text) : given;
    const at = rest.findIndex(isHeard);
    const callback = rest[at];

    if (isHeard(callback)) {
      const both: Heard = (error, result) => {
        heard(error, result);
        callback(error, result);
      };

      return ask.call(this, clean, ...rest.with(at, both));
    }

    const answer = ask.call(this, clean, ...rest);
    answer?.then?.(
      (result) => heard(null, result),
      (error) => heard(error),
    );

    return answer;
  };

  // The pool waits for a client first, and by then the stack of who asked is gone.
  pools.query = function query(given, ...rest) {
    const text = textOf(given);

    return askPool.call(
      this,
      isString(text) && (isString(given) || isOwnWay(given) === false)
        ? withText(given, withSite(text, siteHere(root)))
        : given,
      ...rest,
    );
  };

  return () => {
    clients.query = ask;
    pools.query = askPool;
  };
}
