/**
 * A JavaScript pattern as a table that `wire.matches` runs. The table accepts exactly the texts
 * the pattern accepts: the pattern is parsed, made into an automaton and that one into a
 * deterministic table. What the parser does not know (a look-ahead, a back reference, a flag that
 * changes the meaning) is refused, never approximated.
 */

export interface PatternTable {
  /** The first character of every class, ascending from 0. */
  readonly starts: readonly number[];
  /** Per state one row of classes: the next state, or 65535 for no match. */
  readonly next: readonly number[];
  readonly accepting: readonly boolean[];
  /** Read per UTF-16 unit, as a pattern without the `u` flag does. */
  readonly byUnit: boolean;
}

export class UnsupportedPattern extends Error {}

type Range = readonly [first: number, last: number];

type Node =
  | { readonly kind: "set"; readonly ranges: readonly Range[] }
  | { readonly kind: "sequence" | "choice"; readonly parts: readonly Node[] }
  | { readonly kind: "repeat"; readonly item: Node; readonly min: number; readonly max: number }
  | { readonly kind: "start" | "end" }
  /** `(?!x)`: the next character, if there is one, is none of these. */
  | { readonly kind: "not"; readonly ranges: readonly Range[] };

const NO_MATCH = 65535;

/** A table above this is a sign that the pattern should be a predicate of its own. */
const MAX_STATES = 1200;

const DIGIT: readonly Range[] = [[48, 57]];

const WORD: readonly Range[] = [
  [48, 57],
  [65, 90],
  [95, 95],
  [97, 122],
];

const SPACE: readonly Range[] = [
  [9, 13],
  [32, 32],
  [160, 160],
  [5760, 5760],
  [8192, 8202],
  [8232, 8233],
  [8239, 8239],
  [8287, 8287],
  [12288, 12288],
  [65279, 65279],
];

const LINE_END: readonly Range[] = [
  [10, 10],
  [13, 13],
  [8232, 8233],
];

function negate(ranges: readonly Range[], last: number): readonly Range[] {
  const out: Range[] = [];
  let from = 0;

  for (const [first, end] of ranges.toSorted((a, b) => a[0] - b[0])) {
    if (first > from) out.push([from, first - 1]);
    from = Math.max(from, end + 1);
  }

  return from <= last ? [...out, [from, last]] : out;
}

/** The characters that the `i` flag holds equal to one of `ranges`, as this engine itself says. */
function inAnyCase(ranges: readonly Range[], flags: string): readonly Range[] {
  const key = `${flags} ${ranges.join(" ")}`;
  const known = CASED.get(key) ?? casedRanges(ranges, flags);

  CASED.set(key, known);

  return known;
}

/** Every character is tried once per set, which takes long enough to remember. */
const CASED = new Map<string, readonly Range[]>();

function casedRanges(ranges: readonly Range[], flags: string): readonly Range[] {
  const escaped = (point: number) =>
    flags.includes("u")
      ? `\\u{${point.toString(16)}}`
      : `\\u${point.toString(16).padStart(4, "0")}`;

  const set = new RegExp(
    `^[${ranges.map(([first, last]) => `${escaped(first)}-${escaped(last)}`).join("")}]$`,
    flags,
  );

  const out: [number, number][] = [];
  const last = flags.includes("u") ? 0x10ffff : 0xffff;

  for (let point = 0; point <= last; point += 1) {
    if (set.test(String.fromCodePoint(point)) === false) continue;
    const open = out.at(-1);

    if (open !== undefined && open[1] === point - 1) open[1] = point;
    else out.push([point, point]);
  }

  return out;
}

const CONTROL = new Map([
  ["t", 9],
  ["n", 10],
  ["v", 11],
  ["f", 12],
  ["r", 13],
  ["0", 0],
]);

/** Reads the subset of the grammar the contract uses. */
class PatternParser {
  private at = 0;
  private readonly source: readonly string[];
  private readonly last: number;

  constructor(
    source: string,
    private readonly flags: string,
  ) {
    const unicode = flags.includes("u");

    this.source = unicode ? [...source] : source.split("");
    this.last = unicode ? 0x10ffff : 0xffff;
  }

  parse(): Node {
    const node = this.choice();

    if (this.at < this.source.length) throw new UnsupportedPattern(`"${this.peek()}" out of place`);

    return node;
  }

  private peek() {
    return this.source[this.at];
  }

  private take() {
    const c = this.source[this.at];

    if (c === undefined) throw new UnsupportedPattern("the pattern ends too early");
    this.at += 1;

    return c;
  }

  private accept(text: string) {
    if (this.source.slice(this.at, this.at + text.length).join("") !== text) return false;
    this.at += text.length;

    return true;
  }

  private choice(): Node {
    const parts = [this.sequence()];

    while (this.accept("|")) parts.push(this.sequence());

    return parts.length === 1 && parts[0] !== undefined ? parts[0] : { kind: "choice", parts };
  }

  private sequence(): Node {
    const parts: Node[] = [];

    while (this.peek() !== undefined && this.peek() !== "|" && this.peek() !== ")")
      parts.push(this.quantified(this.atom()));

    return { kind: "sequence", parts };
  }

  private atom(): Node {
    const c = this.take();

    if (c === "^") return { kind: "start" };

    if (c === "$") return { kind: "end" };

    if (c === ".") return { kind: "set", ranges: negate(LINE_END, this.last) };

    if (c === "[") return this.set();

    if (c === "\\") return { kind: "set", ranges: this.cased(this.escape()) };

    if (c === "(") {
      if (this.accept("?!")) return this.notNext();

      if (this.accept("?:") === false && this.peek() === "?")
        throw new UnsupportedPattern("a look-around or a named group");
      const inner = this.choice();

      if (this.accept(")") === false) throw new UnsupportedPattern("a group without an end");

      return inner;
    }

    if ("*+?{}])".includes(c)) throw new UnsupportedPattern(`"${c}" out of place`);

    return { kind: "set", ranges: this.cased([this.single(c)]) };
  }

  private cased(ranges: readonly Range[]) {
    return this.flags.includes("i") ? inAnyCase(ranges, this.flags) : ranges;
  }

  /** A look-ahead that only says which single character may not follow. */
  private notNext(): Node {
    const inner = this.choice();
    const [only, ...more] = inner.kind === "sequence" ? inner.parts : [];

    if (this.accept(")") === false) throw new UnsupportedPattern("a group without an end");

    if (only?.kind !== "set" || more.length > 0)
      throw new UnsupportedPattern("a look-ahead of more than one character");

    return { kind: "not", ranges: only.ranges };
  }

  private single(c: string): Range {
    const point = c.codePointAt(0) ?? 0;

    return [point, point];
  }

  private escape(): readonly Range[] {
    const c = this.take();

    if (c === "d") return DIGIT;

    if (c === "w") return WORD;

    if (c === "s") return SPACE;

    if ("DWS".includes(c) && this.flags.includes("i"))
      throw new UnsupportedPattern(`the escape \\${c} in any case`);

    if (c === "D") return negate(DIGIT, this.last);

    if (c === "W") return negate(WORD, this.last);

    if (c === "S") return negate(SPACE, this.last);
    const control = CONTROL.get(c);

    if (control !== undefined) return [[control, control]];

    if (c === "x" || c === "u") {
      const digits = this.source.slice(this.at, this.at + (c === "x" ? 2 : 4)).join("");

      if (/^(?:[0-9a-f]{2}|[0-9a-f]{4})$/iu.test(digits) === false)
        throw new UnsupportedPattern(`the escape \\${c}${digits}`);
      this.at += digits.length;
      const point = Number.parseInt(digits, 16);

      return [[point, point]];
    }

    if (/[A-Za-z0-9]/u.test(c)) throw new UnsupportedPattern(`the escape \\${c}`);

    return [this.single(c)];
  }

  private set(): Node {
    const negated = this.accept("^");
    const ranges: Range[] = [];

    while (this.accept("]") === false) {
      const c = this.take();
      const first = c === "\\" ? this.setEscape() : [this.single(c)];
      const [low] = first;

      if (this.peek() === "-" && this.source[this.at + 1] !== "]" && first.length === 1) {
        this.at += 1;
        const d = this.take();
        const [high] = d === "\\" ? this.setEscape() : [this.single(d)];

        if (low === undefined || high === undefined || low[0] !== low[1] || high[0] !== high[1])
          throw new UnsupportedPattern("a range between classes");
        ranges.push([low[0], high[1]]);
      } else ranges.push(...first);
    }

    const cased = this.cased(ranges);

    return { kind: "set", ranges: negated ? negate(cased, this.last) : cased };
  }

  /** In a set `\b` is a backspace, which no contract pattern means; it is refused with the rest. */
  private setEscape() {
    return this.escape();
  }

  private quantified(item: Node): Node {
    const c = this.peek();
    let bounds: readonly [number, number] | undefined;

    if (c === "*") bounds = [0, Number.POSITIVE_INFINITY];

    if (c === "+") bounds = [1, Number.POSITIVE_INFINITY];

    if (c === "?") bounds = [0, 1];

    if (bounds !== undefined) this.at += 1;
    else if (c === "{") {
      const text = this.source.slice(this.at, this.source.indexOf("}", this.at) + 1).join("");
      const found = /^\{(\d+)(,?)(\d*)\}$/u.exec(text);

      if (found === null) throw new UnsupportedPattern(`the count ${text}`);
      const min = Number(found[1]);
      const open = found[3] === "" ? Number.POSITIVE_INFINITY : Number(found[3]);

      bounds = [min, found[2] === "" ? min : open];
      this.at += text.length;
    }

    if (bounds === undefined) return item;

    if (item.kind === "start" || item.kind === "end" || item.kind === "not")
      throw new UnsupportedPattern("a repeated anchor");
    // A lazy quantifier matches the same texts: only which part it takes differs.
    this.accept("?");

    return { kind: "repeat", item, min: bounds[0], max: bounds[1] };
  }
}

interface State {
  readonly free: number[];
  /** Followed only where the text has not begun, or has ended. */
  readonly atStart: number[];
  readonly atEnd: number[];
  /** Followed by any text whose next character is in none of these ranges. */
  readonly guarded: { readonly ranges: readonly Range[]; readonly to: number }[];
  readonly moves: { readonly ranges: readonly Range[]; readonly to: number }[];
}

/** An entry of a set of states is `guard * GUARD + state`: `guard` says what may not come next. */
const GUARD = 2 ** 20;

class Automaton {
  readonly states: State[] = [];
  private readonly guards: (readonly Range[])[] = [[]];

  forbidden(guard: number): readonly Range[] {
    return this.guards[guard] ?? [];
  }

  private guardOf(ranges: readonly Range[]) {
    const all = [...new Map(ranges.map((range) => [range.join(), range])).values()].toSorted(
      (a, b) => a[0] - b[0] || a[1] - b[1],
    );

    const known = this.guards.findIndex((guard) => guard.join() === all.join());

    return known === -1 ? this.guards.push(all) - 1 : known;
  }

  /** Whether one of `states` is `state`, whatever may come next. */
  holds(states: ReadonlySet<number>, state: number) {
    return [...states].some((index) => index % GUARD === state);
  }

  add() {
    this.states.push({ free: [], atStart: [], atEnd: [], guarded: [], moves: [] });

    return this.states.length - 1;
  }

  at(index: number): State {
    const state = this.states[index];

    if (state === undefined) throw new Error(`No state ${index}`);

    return state;
  }

  /** Adds `node` from `from` on and answers the state after it. */
  build(node: Node, from: number): number {
    if (node.kind === "sequence")
      return node.parts.reduce((state, part) => this.build(part, state), from);
    const end = this.add();

    if (node.kind === "set") this.at(from).moves.push({ ranges: node.ranges, to: end });
    else if (node.kind === "start") this.at(from).atStart.push(end);
    else if (node.kind === "end") this.at(from).atEnd.push(end);
    else if (node.kind === "not") this.at(from).guarded.push({ ranges: node.ranges, to: end });
    else if (node.kind === "choice")
      for (const part of node.parts) this.at(this.build(part, from)).free.push(end);
    else if (node.kind === "repeat") {
      let state = from;

      for (let i = 0; i < node.min; i += 1) state = this.build(node.item, state);

      if (node.max === Number.POSITIVE_INFINITY) {
        const loop = this.add();

        this.at(state).free.push(loop);
        this.at(this.build(node.item, loop)).free.push(loop);
        this.at(loop).free.push(end);
      } else {
        for (let i = node.min; i < node.max; i += 1) {
          this.at(state).free.push(end);
          state = this.build(node.item, state);
        }

        this.at(state).free.push(end);
      }
    }

    return end;
  }

  closure(states: Iterable<number>, where: { start: boolean; end: boolean }) {
    const found = new Set<number>(states);

    for (const index of found) {
      const state = this.at(index % GUARD);
      const guard = Math.floor(index / GUARD);
      const add = (next: number, forbidden = guard) => found.add(forbidden * GUARD + next);

      for (const next of state.free) add(next);

      if (where.start) for (const next of state.atStart) add(next);

      if (where.end) for (const next of state.atEnd) add(next);

      for (const { ranges, to } of state.guarded)
        add(to, this.guardOf([...this.forbidden(guard), ...ranges]));
    }

    return found;
  }
}

/** The first characters of the classes: within one class every move of the automaton agrees. */
function classStarts(automaton: Automaton) {
  const starts = new Set([0]);

  for (const state of automaton.states)
    for (const { ranges } of [...state.moves, ...state.guarded])
      for (const [first, last] of ranges) {
        starts.add(first);
        starts.add(last + 1);
      }

  return [...starts].toSorted((a, b) => a - b);
}

const isIn = (ranges: readonly Range[], point: number) =>
  ranges.some(([low, high]) => point >= low && point <= high);

export function patternTable(source: string, flags: string): PatternTable {
  if (["", "u", "i", "iu"].includes(flags) === false)
    throw new UnsupportedPattern(`the flags "${flags}"`);
  const automaton = new Automaton();
  const entry = automaton.add();
  const last = automaton.build(new PatternParser(source, flags).parse(), entry);

  // `test` finds the pattern anywhere: any text may come before it, and any after it.
  const before = automaton.add();
  const everything: readonly Range[] = [[0, 0x10ffff]];

  automaton.at(before).moves.push({ ranges: everything, to: before });
  automaton.at(before).free.push(entry);
  automaton.at(last).moves.push({ ranges: everything, to: last });

  const starts = classStarts(automaton);
  const ids = new Map<string, number>();
  const queue: ReadonlySet<number>[] = [];
  const next: number[] = [];
  const accepting: boolean[] = [];

  const idOf = (states: ReadonlySet<number>) => {
    if (states.size === 0) return NO_MATCH;
    const key = [...states].toSorted((a, b) => a - b).join();
    const known = ids.get(key);

    if (known !== undefined) return known;

    if (ids.size >= MAX_STATES)
      throw new UnsupportedPattern(`more than ${MAX_STATES} states for one pattern`);
    ids.set(key, ids.size);
    queue.push(states);

    return ids.size - 1;
  };

  idOf(automaton.closure([before], { start: true, end: false }));

  for (const states of queue) {
    const first = accepting.length === 0;

    accepting.push(automaton.holds(automaton.closure(states, { start: first, end: true }), last));

    for (const start of starts) {
      const reached = new Set<number>();

      for (const index of states) {
        if (isIn(automaton.forbidden(Math.floor(index / GUARD)), start)) continue;

        for (const { ranges, to } of automaton.at(index % GUARD).moves)
          if (isIn(ranges, start)) reached.add(to);
      }

      next.push(idOf(automaton.closure(reached, { start: false, end: false })));
    }
  }

  return withoutDeadStates({ starts, next, accepting, byUnit: flags.includes("u") === false });
}

/**
 * A state no accepting one is reachable from becomes "no match". Without it a pattern that begins
 * with `^` would keep a state for every text that already failed.
 */
function withoutDeadStates(table: PatternTable): PatternTable {
  const width = table.starts.length;
  const alive = new Set(table.accepting.flatMap((accepts, state) => (accepts ? [state] : [])));

  for (let grew = true; grew;) {
    grew = false;

    table.accepting.forEach((_, state) => {
      const row = table.next.slice(state * width, (state + 1) * width);

      if (alive.has(state) === false && row.some((to) => alive.has(to))) {
        alive.add(state);
        grew = true;
      }
    });
  }

  // State 0 is where every text begins, so it stays, also when nothing matches.
  const kept = table.accepting.flatMap((_, state) =>
    state === 0 || alive.has(state) ? [state] : [],
  );

  const renamed = new Map(kept.map((state, index) => [state, index]));

  return {
    ...table,
    accepting: kept.map((state) => table.accepting[state] === true),
    next: kept.flatMap((state) =>
      table.next
        .slice(state * width, (state + 1) * width)
        .map((to) => (alive.has(to) ? (renamed.get(to) ?? NO_MATCH) : NO_MATCH)),
    ),
  };
}

/** Runs a table as `wire.matches` does, for the tests. */
export function matchesTable(table: PatternTable, text: string): boolean {
  const points = table.byUnit
    ? text.split("").map((unit) => unit.charCodeAt(0))
    : [...text].map((c) => c.codePointAt(0) ?? 0);

  let state = 0;

  for (const point of points) {
    const column = table.starts.findLastIndex((start) => start <= point);

    state = table.next[state * table.starts.length + column] ?? NO_MATCH;

    if (state === NO_MATCH) return false;
  }

  return table.accepting[state] === true;
}
