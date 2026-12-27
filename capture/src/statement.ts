/** What the driver sent, as one line of the capture file. */

export type Parameter = string | null;

export interface Sent {
  readonly kind: "sent";
  /** The order in which the driver got them, over all connections. */
  readonly order: number;
  readonly connection: number;
  /** The transaction it ran in; `null` outside one. */
  readonly transaction: number | null;
  /** Exactly what Postgres got. */
  readonly text: string;
  /** As the driver sends them: every value is a text by then. */
  readonly parameters: readonly Parameter[];
  /** `path:line:column` in the source, of the call that started the query. */
  readonly site: string | null;
}

/** Comes later than its `Sent`: other connections go on in between. */
export interface Answered {
  readonly kind: "answered";
  readonly order: number;
  readonly rows: number;
  /** The names that Postgres gave the columns, in their order. */
  readonly columns?: readonly string[];
  /** The type that Postgres gave each column, by its number in `pg_type`. */
  readonly oids?: readonly number[];
  /** The code of Postgres, when it refused. */
  readonly error: string | null;
}

/** Put between the statements by whoever asks the questions, so that each belongs to a request. */
export interface Mark {
  readonly kind: "mark";
  readonly name: string;
  /** The rows were put back as they were before the first request. */
  readonly isRestored: boolean;
}

/**
 * What the source calls the columns of a `select({ … })` of Drizzle, in the order of the columns: the property of the answer
 * that each one becomes. Without an object the properties are those of the schema, and nothing is written.
 */
export interface Selected {
  readonly kind: "selected";
  readonly site: string;
  /** `jar.id` for a property of a nested object. */
  readonly properties: readonly string[];
}

export type Line = Sent | Answered | Mark | Selected;

export interface Statement extends Omit<Sent, "kind"> {
  readonly request: string;
  readonly rows: number;
  readonly error: string | null;
  readonly columns?: readonly string[];
  readonly oids?: readonly number[];
}

/** The file as statements, in order, each with its answer and the request that it was sent for. */
export function statementsIn(lines: readonly Line[]): readonly Statement[] {
  const answers = new Map(
    lines.flatMap((line) => (line.kind === "answered" ? [[line.order, line] as const] : [])),
  );

  const statements: Statement[] = [];
  let request = "";

  for (const line of lines) {
    if (line.kind === "mark") request = line.name;

    if (line.kind !== "sent") continue;
    const { kind: _, ...sent } = line;
    const { rows = 0, error = null, columns, oids } = answers.get(line.order) ?? {};

    statements.push({
      ...sent,
      request,
      rows,
      error,
      ...(columns !== undefined && { columns }),
      ...(oids !== undefined && { oids }),
    });
  }

  return statements.toSorted((one, other) => one.order - other.order);
}

export const linesOf = (text: string): readonly Line[] =>
  text.split("\n").flatMap((line): Line[] => (line === "" ? [] : [JSON.parse(line)]));
