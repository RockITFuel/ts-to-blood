/** Handlers as an app has them without a declared output, one for each form that a type can have. */

interface Row {
  readonly id: number;
  readonly made: Date;
  readonly note: string | null;
}

type Id = string & { readonly __brand: "Id" };

interface Tree {
  readonly children: readonly Tree[];
}

interface MayBeLeftOut {
  readonly a?: string;
  readonly b: number | undefined;
}

type Event =
  | { readonly kind: "a"; readonly at: Date }
  | { readonly kind: "b"; readonly why: string };

type Search = { readonly found: null } | { readonly found: string };

type Table = Record<string, number>;

const counts: Table = Object.fromEntries([["a", 1]]);

interface Named {
  readonly id: Id | undefined;
}

interface Unknown {
  readonly a: unknown;
}

interface MoreKeys {
  readonly [key: string]: number;
  readonly a: 1;
}

const base = { handler: <Value>(run: () => Value) => run };

const row: Row = { id: 1, made: new Date(0), note: null };

export const whole = {
  row: base.handler(async () => row),
  rows: base.handler(async () => ({ rows: [row, { ...row, note: "a" }], total: 1 })),
  leftOut: base.handler((): MayBeLeftOut => ({ b: undefined })),
  gapInList: base.handler((): readonly (string | undefined)[] => ["a", undefined]),
  fixed: base.handler(() => ({ kind: "done" as const, isNew: true })),
  oneOf: base.handler((): Event => ({ kind: "a", at: new Date(1) })),
  branches: base.handler((): Search => ({ found: null })),
  table: base.handler(() => counts),
  set: base.handler(() => new Set(["a"])),
  brand: base.handler((): Named => ({ id: undefined })),
  bigint: base.handler(() => ({ a: -12n })),
  pair: base.handler((): readonly [number, number] => [1, 2]),
};

export const nothing = {
  silent: base.handler(async () => {}),
};

export const lost = {
  any: base.handler(() => ({ a: JSON.parse("1") })),
  unknown: base.handler((): Unknown => ({ a: 1 })),
  map: base.handler(() => new Map([["a", 1]])),
  function: base.handler(() => ({ a: () => 1 })),
  class: base.handler(() => ({ a: new URL("https://example.com") })),
  recursive: base.handler((): Tree => ({ children: [] })),
  maybe: base.handler((): string | undefined => undefined),
  moreKeys: base.handler((): MoreKeys => ({ a: 1 })),
};
