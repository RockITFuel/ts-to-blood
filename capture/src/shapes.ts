import type { Parameter } from "./statement.ts";

/**
 * A text without what only the length of a list changes. Drizzle writes `in ($1, $2, $3)` with a
 * parameter for each value, so every length is another text while it is one query. Here it is
 * `= any ($1)`, with the list as one parameter, as `sql/` and Blood write it.
 */
export interface Shape {
  readonly text: string;
  readonly parameters: readonly Parameter[];
}

const PART = /(not\s+)?\bin\s*\((\s*\$\d+(?:\s*,\s*\$\d+)*\s*)\)|\$(\d+)/giu;

const quoted = (value: Parameter) =>
  value === null ? "NULL" : `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

export function shapeOf(text: string, parameters: readonly Parameter[]): Shape {
  const taken: Parameter[] = [];
  const places = new Map<number, number>();

  const valueOf = (number: number) => parameters[number - 1] ?? null;

  const add = (value: Parameter) => {
    taken.push(value);

    return taken.length;
  };

  const shaped = text.replaceAll(PART, (_, not?: string, list?: string, single?: string) => {
    if (list === undefined) {
      const number = Number(single);
      // A parameter that stands in the text twice stays one.
      const place = places.get(number) ?? add(valueOf(number));
      places.set(number, place);

      return `$${place}`;
    }

    const values = [...list.matchAll(/\$(\d+)/gu)].map(([, number]) => valueOf(Number(number)));
    const place = add(`{${values.map(quoted).join(",")}}`);

    return not === undefined ? `= any ($${place})` : `<> all ($${place})`;
  });

  return { text: shaped, parameters: taken };
}
