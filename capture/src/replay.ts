import type { Client } from "pg";
import type { BloodFor, BloodStatement } from "./held.ts";
import { inOrder } from "./in-order.ts";
import { type Probed, Probes, type Side } from "./probe.ts";
import { countOf, differenceOf, LEFT_BEHIND } from "./rows.ts";
import { isLock, Session } from "./session.ts";
import { shapeOf } from "./shapes.ts";
import type { Line, Sent } from "./statement.ts";

/**
 * Sends what TypeScript sent once more, in the same order, on a copy of the same rows. At each statement
 * Blood's own is asked first and undone, so both meet the same rows: those that all statements before
 * have left. Everything runs in one transaction, which is undone where the rows were put back.
 */

export interface Held {
  readonly sent: Sent;
  readonly request: string;
  readonly statement: BloodStatement | undefined;
  /** Why there is nothing to hold it against. */
  readonly without: string | undefined;
  readonly rows: number;
  readonly bloodRows: number;
  /** What is not the same; `undefined` when all of it is, or nothing was held against it. */
  readonly difference: string | undefined;
}

/** TypeScript's own statement did something else now than when it was written down. */
export interface Strayed {
  readonly sent: Sent;
  readonly recorded: string;
  readonly replayed: string;
}

export interface Replayed {
  /** With one of these the rows are not those of the recording, and nothing after it counts. */
  readonly strayed: readonly Strayed[];
  readonly held: readonly Held[];
  /** The conditions of a text of `shapeOf`, sent from one place. */
  readonly conditionsAt: (place: string, shape: string, side: Side) => readonly Probed[];
  /** Whether that text could not be taken apart, so that its conditions say nothing. */
  readonly isUnread: (place: string, shape: string) => boolean;
}

export interface ReplayOptions {
  readonly bloodFor: BloodFor;
  /** The place of a statement whose conditions are asked about; empty for one of another file. */
  readonly placeOf: (sent: Sent) => string;
}

const CONTROL = /^\s*(?:begin|start\s+transaction|commit|end|rollback|savepoint|release|abort)\b/iu;

const STARTS = /^\s*(?:begin|start\s+transaction)\b/iu;

const UNDOES = /^\s*(?:rollback|abort)\s*;?\s*$/iu;

const keyOf = (place: string, shape: string, side: Side) => `${side} ${place}\n${shape}`;

export async function replay(
  client: Client,
  lines: readonly Line[],
  { bloodFor, placeOf }: ReplayOptions,
): Promise<Replayed> {
  const session = new Session(client);
  const probes = new Probes(session);
  const held: Held[] = [];
  const strayed: Strayed[] = [];

  const answers = new Map(
    lines.flatMap((line) => (line.kind === "answered" ? [[line.order, line] as const] : [])),
  );

  let request = "";
  let earlier: Sent[] = [];

  await session.command("begin");

  await inOrder(lines, async (line) => {
    if (line.kind === "mark") {
      request = line.name;
      earlier = [];

      if (line.isRestored) {
        await session.command("rollback");
        await session.command("begin");
      }
    }

    if (line.kind !== "sent") return;
    const { text, parameters } = line;

    if (CONTROL.test(text)) {
      if (STARTS.test(text)) await session.command("savepoint block");

      if (UNDOES.test(text)) await session.command("rollback to block");

      return;
    }

    const blood = bloodFor(line, earlier);
    earlier.push(line);
    const statement = blood instanceof Object ? blood : undefined;
    const names = statement?.names;
    const asked = statement && { text: statement.sql, values: statement.values };
    const other = asked && (await session.attempt(asked));
    const place = placeOf(line);

    if (place !== "") {
      const shape = shapeOf(text, parameters).text;
      const typescript = { text, values: parameters };
      await probes.probe(keyOf(place, shape, "typescript"), typescript, asked, { names });

      if (asked !== undefined)
        await probes.probe(keyOf(place, shape, "blood"), asked, typescript, {
          side: "blood",
          names,
        });
    }

    const typescript = { text, values: parameters };

    // A row remembers a lock that was undone, so who asks first can look different. What is really lost is
    // lost in the other order as well.
    const turned =
      asked !== undefined && isLock(text)
        ? { own: await session.attempt(typescript), other: await session.attempt(asked) }
        : undefined;

    const own = await session.attempt(typescript, true);
    const first = other && differenceOf(own, other, text, names);

    const difference =
      first === LEFT_BEHIND && turned !== undefined
        ? differenceOf(turned.own, turned.other, text, names)
        : first;

    const answer = answers.get(line.order);
    const recorded = answer?.error ?? `${answer?.rows ?? 0} rows`;
    const replayed = own.error ?? `${own.count} rows`;

    // A refusal is written down by its code and answered here in words: that both refuse is enough.
    if (
      answer !== undefined &&
      recorded !== replayed &&
      (answer.error === null || own.error === undefined)
    )
      strayed.push({ sent: line, recorded, replayed });

    held.push({
      sent: line,
      request,
      statement,
      without: blood instanceof Object ? undefined : blood,
      rows: countOf(own),
      bloodRows: other === undefined ? 0 : countOf(other),
      difference,
    });
  });

  await session.command("rollback");

  return {
    held,
    strayed,
    conditionsAt: (place, shape, side) => probes.of(keyOf(place, shape, side)),
    isUnread: (place, shape) =>
      probes.isUnread(keyOf(place, shape, "typescript")) ||
      probes.isUnread(keyOf(place, shape, "blood")),
  };
}
