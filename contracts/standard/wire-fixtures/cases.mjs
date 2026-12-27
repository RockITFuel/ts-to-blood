import { Predicate } from "effect";

/** What is asked of every version. The router and the values are ours; what travels is made by oRPC alone. */

const at = new Date("2026-01-02T03:04:05.678Z");

/** One value for each kind that a mark exists for, and for the places where a mark can stand. */
export const VALUES = {
  plain: () => ({ id: 1, name: "n", none: null, yes: true }),
  text: () => "only a text",
  "nothing at all": () => undefined,
  null: () => null,
  date: () => ({ at }),
  "date without a time": () => ({ at: new Date(Number.NaN) }),
  bigint: () => ({ n: -12n }),
  nan: () => ({ n: Number.NaN }),
  infinity: () => ({ n: Number.POSITIVE_INFINITY, m: Number.NEGATIVE_INFINITY }),
  "undefined under a key": () => ({ a: undefined, b: 1 }),
  "undefined in a list": () => ["a", undefined, null],
  url: () => ({ to: new URL("https://example.test/a?b=1") }),
  regexp: () => ({ like: /a+/gi }),
  set: () => ({ all: new Set(["a", "b"]) }),
  map: () => ({ by: new Map([["a", 1]]) }),
  "dates in a set and in a map": () => ({ all: new Set([at]), by: new Map([["k", at]]) }),
  "a date alone": () => at,
  "dates in a list": () => ({ rows: [{ at }, { at: null }, { at }] }),
  "keys that look like something else": () => ({ "a.b": at, 0: at, "": at, é: at }),
};

/** A schema by the Standard Schema interface, so that no library has a say in the words. */
export const needsName = {
  "~standard": {
    version: 1,
    vendor: "fixture",
    validate: (value) =>
      Predicate.isString(value?.name)
        ? { value }
        : { issues: [{ message: "name has to be a text", path: ["name"] }] },
  },
};

/** The same router for every version: `os`, `ORPCError` and `withEventMeta` are those of that version. */
export function routerOf({ os, ORPCError, withEventMeta }, values) {
  const errors = {
    CONFLICT: { status: 409, message: "It changed" },
  };

  return {
    echo: os.handler(({ input }) => input),
    deep: { er: { echo: os.handler(({ input }) => input) } },
    give: os.handler(({ input }) => values[input]()),
    // oRPC 1 only answers a GET for a procedure that says so; oRPC 2 has no such rule here.
    read: (os.route?.({ method: "GET" }) ?? os).handler(({ input }) => input),
    named: os.input(needsName).handler(({ input }) => input),
    fails: {
      known: os.handler(() => {
        throw new ORPCError("NOT_FOUND", { message: "Not there" });
      }),
      data: os.handler(() => {
        throw new ORPCError("CONFLICT", { message: "Late", data: { since: at } });
      }),
      declared: os.errors(errors).handler(({ errors: own }) => {
        throw own.CONFLICT();
      }),
      own: os.handler(() => {
        throw new ORPCError("OUT_OF_STOCK", { message: "None left" });
      }),
      unexpected: os.handler(() => {
        throw new Error("a secret of the server");
      }),
    },
    live: {
      values: os.handler(async function* () {
        yield { n: 1, at };
        yield { n: 2, at };
      }),
      withMeta: os.handler(async function* () {
        yield withEventMeta({ n: 1 }, { id: "e1", retry: 2000 });

        return { last: true };
      }),
      fails: os.handler(async function* () {
        yield 1;
        throw new ORPCError("CONFLICT", { message: "Stopped", data: { since: at } });
      }),
    },
  };
}

/** By GET, where a client is set to that. */
export const READS = [
  { name: "GET: a procedure that reads", call: (client) => client.read({ at, b: "é&=" }) },
  { name: "GET: any other procedure", call: (client) => client.echo(1) },
];

/** What a client asks, one call each. `call` gets the client of that version. */
export const CALLS = [
  ...Object.keys(VALUES).map((name) => ({
    name: `answer: ${name}`,
    call: (client) => client.give(name),
  })),
  ...["date", "bigint", "undefined in a list", "undefined under a key", "nothing at all"].map(
    (name) => ({ name: `input: ${name}`, call: (client) => client.echo(VALUES[name]()) }),
  ),
  { name: "a path of three names", call: (client) => client.deep.er.echo(1) },
  { name: "error: an input that does not fit", call: (client) => client.named({ name: 1 }) },
  { name: "error: a known code", call: (client) => client.fails.known() },
  { name: "error: with a date in its data", call: (client) => client.fails.data() },
  { name: "error: declared by the procedure", call: (client) => client.fails.declared() },
  { name: "error: a code of the app", call: (client) => client.fails.own() },
  { name: "error: thrown by accident", call: (client) => client.fails.unexpected() },
  { name: "live: values", call: (client) => client.live.values(), isLive: true },
  {
    name: "live: id, retry and an end value",
    call: (client) => client.live.withMeta(),
    isLive: true,
  },
  { name: "live: an error on the way", call: (client) => client.live.fails(), isLive: true },
];

export const BATCH = (client) => [client.give("date"), client.fails.known(), client.echo({ n: 1 })];

/** Bodies that no client of this version sends: what the server makes of them. `kinds` names a date in both forms. */
export const BODIES = [
  { name: "no body", body: "" },
  { name: "no json key", body: "{}" },
  { name: "an empty list of marks", body: '{"json":{"a":1},"meta":[]}' },
  { name: "more keys beside json", body: '{"json":1,"other":2}' },
  { name: "no JSON", body: "{" },
  {
    name: "a date by number",
    body: '{"json":{"at":"2026-01-02T03:04:05.678Z"},"meta":[[1,"at"]]}',
  },
  {
    name: "a date by name",
    body: '{"json":{"at":"2026-01-02T03:04:05.678Z"},"meta":[["date","at"]]}',
  },
  { name: "a kind that nobody knows", body: '{"json":{"at":"x"},"meta":[["other","at"]]}' },
  { name: "a mark that points at nothing", body: '{"json":{},"meta":[[1,"at"],["date","at"]]}' },
  {
    name: "a mark on a value of another kind",
    body: '{"json":{"at":1},"meta":[[1,"at"],["date","at"]]}',
  },
];

const error = (more) =>
  JSON.stringify({ json: { defined: false, code: "NOT_FOUND", ...more, message: "Not there" } });

/** Answers that a server of another version would give: what the client makes of them. */
export const ANSWERS = [
  { name: "a date by number", status: 200, answer: BODIES[5].body },
  { name: "a date by name", status: 200, answer: BODIES[6].body },
  {
    name: "a date without a mark",
    status: 200,
    answer: '{"json":{"at":"2026-01-02T03:04:05.678Z"}}',
  },
  { name: "an error with status", status: 404, answer: error({ status: 404 }) },
  { name: "an error without status", status: 404, answer: error({}) },
];
