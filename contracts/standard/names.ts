/** Names for generated types and fields: what Blood takes as a name, and one name for one shape. */

/** `portal-quotes:sign` and `setStep` become `PortalQuotesSign` and `SetStep`. */
export const pascal = (name: string): string =>
  name
    .split(/[^A-Za-z0-9]+/u)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");

/** `orderItems` becomes `order_items`: a Blood package, namespace or constant name. */
export const snake = (name: string): string =>
  name
    .replaceAll(/([a-z0-9])([A-Z])/gu, "$1_$2")
    .replaceAll(/[^A-Za-z0-9]+/gu, "_")
    .toLowerCase();

/** The words Blood's parser refuses as a name, found by compiling each of them. */
const RESERVED: ReadonlySet<string> = new Set(
  "break const continue else enum false fn for if let loop match move mut namespace priv region return self struct test true while".split(
    " ",
  ),
);

export const identifier = (name: string) => (RESERVED.has(name) ? `r#${name}` : name);

/** A key or a literal that can be a name in Blood as it is. */
export const isIdentifier = (text: string) => /^[A-Za-z_][A-Za-z0-9_]*$/u.test(text);

/** The names of Blood's prelude and of what every generated file refers to. */
const TAKEN = ["Option", "Result", "Vec", "Map", "Set", "Bytes", "Self", "Ordering", "Json"];

/** The names given out in one namespace: one name is one shape. */
export class NameRegistry {
  private readonly shapes = new Map<string, string>(TAKEN.map((name) => [name, "taken"]));

  /** The first candidate that is free or already means this shape, else the last one numbered. */
  claim(candidates: readonly string[], shape: string): string {
    const last = candidates.at(-1) ?? "Type";
    let count = 2;

    for (const name of candidates) if (this.take(name, shape)) return name;

    while (this.take(`${last}${count}`, shape) === false) count += 1;

    return `${last}${count}`;
  }

  private take(name: string, shape: string) {
    const known = this.shapes.get(name);

    if (known !== undefined) return known === shape;
    this.shapes.set(name, shape);

    return true;
  }
}
