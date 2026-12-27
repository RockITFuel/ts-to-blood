import {
  filled,
  type Answered,
  type History,
  type Input,
  type Json,
  type Step,
} from "./history.ts";
import { inSequence } from "./sequence.ts";

/**
 * Plays one history on two backends and holds what the one did against the other. The reference is the model: what it answers
 * is right, whatever anybody thinks of it.
 */

/** A request with the values of this backend in it. */
export interface Request {
  readonly operation: string;
  readonly as: string;
  readonly input: Input;
}

export interface Answer {
  readonly status: number;
  readonly body: Json;
}

/** Something that left the server for the outside world: a mail, a text, a webhook, a call to another service. */
export interface Effect {
  /** The name that the app gives this way out: `mail`. */
  readonly channel: string;
  readonly to: string;
  readonly content: Json;
}

/** One running server with a store of its own. `R` is what an app calls the rows. */
export interface Backend<A extends Answer, R> {
  readonly ask: (request: Request) => Promise<A>;
  /**
   * What it sent since the start of the history, in order. It throws when something went to a place that nobody captures: a
   * run that let that pass would call two servers equal while one of them mails a customer. Absent when nothing can go out.
   */
  readonly sent?: () => Promise<readonly Effect[]>;
  /** Everything that is stored otherwise than at the start of the history. */
  readonly written: () => Promise<R>;
  /** Back to the start: the same rows for every history. */
  readonly restore: () => Promise<void>;
}

/** What one backend did for one step. */
export interface Side<A extends Answer, R> {
  readonly answer: A;
  readonly rows: R;
  readonly sent: readonly Effect[];
}

/** Steps that went out at the same moment, and what they did together. */
export interface Moment<A extends Answer, R> {
  readonly sides: readonly Side<A, R>[];
}

export interface Difference {
  /** The place, without a value of this one run: `the status`, `public.asset.name`. */
  readonly place: string;
  readonly said: string;
}

/** Holds the steps of one history against each other, in order. It remembers which made ids and moments belong together. */
export type Judge<A extends Answer, R> = (
  step: Step,
  reference: Side<A, R>,
  subject: Side<A, R>,
) => readonly Difference[];

/** A step on both sides, with the rows as they were before it; null for the first step. */
export interface Both<A extends Answer, R> {
  readonly step: Step;
  readonly reference: Side<A, R>;
  readonly subject: Side<A, R>;
  readonly before: { readonly reference: R; readonly subject: R } | null;
}

/**
 * A difference that somebody decided. It has to fit exactly: `fits` sees both sides whole, so another difference in the same
 * step is still found.
 */
export interface Known<A extends Answer, R> {
  readonly name: string;
  readonly fits: (both: Both<A, R>) => boolean;
}

export interface App<A extends Answer, R> {
  readonly name: string;
  readonly judge: () => Judge<A, R>;
  readonly known: readonly Known<A, R>[];
  /** How a refusal is told apart from another with the same status. */
  readonly reasonOf: (answer: A) => string;
}

/** The first step where the two part, or none. */
export interface Verdict {
  readonly steps: number;
  /** Steps that were held against each other. After a known difference the two have other rows, so nothing more is judged. */
  readonly judged: number;
  readonly outcomes: readonly string[];
  readonly known: string | null;
  readonly parted: Parted | null;
}

export interface Parted {
  readonly index: number;
  /** What a smaller history has to keep, so that it does not become one of another fault. */
  readonly law: string;
  readonly reference: Json;
  readonly subject: Json;
  readonly differences: readonly Difference[];
}

/** The steps by the moment at which they are sent. */
export function momentsOf(history: History): readonly (readonly Step[])[] {
  const moments: Step[][] = [];

  for (const step of history) {
    const last = moments.at(-1);

    if (step.isTogether === true && last !== undefined) last.push(step);
    else moments.push([step]);
  }

  return moments;
}

const isDone = ({ status }: Answer) => status >= 200 && status < 300;

/** `together`: as the history says. `forward` and `backward`: one after the other, which is what two at once may look like. */
export type Order = "together" | "forward" | "backward";

export interface Way {
  readonly order?: Order;
  /** Puts the clock of every server that plays on the moment of this step, so that both make the same times. */
  readonly tick?: ((step: number) => void | Promise<void>) | undefined;
}

/**
 * The whole history on these backends, one step at a time for all of them: so they can share a clock. The next step waits for
 * the one before it, as its ids can come from there.
 */
export async function play<A extends Answer, R>(
  backends: readonly Backend<A, R>[],
  history: History,
  { order = "together", tick = () => undefined }: Way = {},
): Promise<readonly (readonly Moment<A, R>[])[]> {
  await tick(0);
  await Promise.all(backends.map((backend) => backend.restore()));

  const playing = backends.map((backend) => ({
    backend,
    before: new Array<Answered>(),
    played: new Array<Moment<A, R>>(),
  }));

  await inSequence(momentsOf(history), async (steps, at) => {
    await tick(at + 1);

    await Promise.all(
      playing.map(async ({ backend, before, played }) => {
        const answers = await answersOf(steps, order, ({ operation, as, input }) => {
          const sent = Object.fromEntries(
            Object.entries(input).map(([key, value]) => [key, filled(value, before)]),
          );

          return backend.ask({ operation, as, input: sent });
        });

        const rows = await backend.written();
        const sent = (await backend.sent?.()) ?? [];

        for (const [index, answer] of answers.entries())
          before.push({
            operation: steps[index]?.operation ?? "",
            isDone: isDone(answer),
            body: answer.body,
          });

        played.push({ sides: answers.map((answer) => ({ answer, rows, sent })) });
      }),
    );
  });

  return playing.map(({ played }) => played);
}

async function answersOf<A>(
  steps: readonly Step[],
  order: Order,
  ask: (step: Step) => Promise<A>,
): Promise<readonly A[]> {
  if (order === "together") return Promise.all(steps.map(ask));

  const inOrder = order === "forward" ? steps : steps.toReversed();
  const answers = await inSequence(inOrder, ask);

  return order === "forward" ? answers : answers.toReversed();
}

export const outcomeOf = <A extends Answer, R>(app: App<A, R>, step: Step, answer: A): string =>
  [`${step.operation}: ${answer.status}`, app.reasonOf(answer)]
    .filter((one) => one !== "")
    .join(" ");

/** Holds two recordings of one history against each other, up to the first step where they part. */
export function judge<A extends Answer, R>(
  app: App<A, R>,
  history: History,
  reference: readonly Moment<A, R>[],
  subject: readonly Moment<A, R>[],
): Verdict {
  const compare = app.judge();
  const outcomes: string[] = [];
  let index = 0;

  for (const [at, steps] of momentsOf(history).entries()) {
    for (const [beside, step] of steps.entries()) {
      const left = reference[at]?.sides[beside];
      const right = subject[at]?.sides[beside];

      if (left === undefined || right === undefined)
        throw new Error(`step ${index} of the history was not played on both sides`);

      const differences = compare(step, left, right);

      outcomes.push(outcomeOf(app, step, left.answer));

      const base = { steps: history.length, judged: index + 1, outcomes };

      if (differences.length > 0) {
        const earlier = { left: reference[at - 1]?.sides[0], right: subject[at - 1]?.sides[0] };

        const before =
          earlier.left === undefined || earlier.right === undefined
            ? null
            : { reference: earlier.left.rows, subject: earlier.right.rows };

        const known = app.known.find((one) =>
          one.fits({ step, reference: left, subject: right, before }),
        );

        if (known !== undefined) return { ...base, known: known.name, parted: null };

        const said = [outcomeOf(app, step, left.answer), outcomeOf(app, step, right.answer)];

        const law =
          said[0] === said[1]
            ? `${said[0]}, and ${differences[0]?.place}`
            : `${said[0]}, and in the other ${said[1]?.slice(step.operation.length + 2)}`;

        return {
          ...base,
          known: null,
          parted: {
            index,
            law,
            reference: { status: left.answer.status, body: left.answer.body },
            subject: { status: right.answer.status, body: right.answer.body },
            differences,
          },
        };
      }

      index += 1;
    }
  }

  return { steps: history.length, judged: index, outcomes, known: null, parted: null };
}

/**
 * One history on both. Two requests at once may end in more than one way, so there the subject is right when the reference does
 * the same in one of its ways: at once, or one after the other in either order.
 */
export async function compareOn<A extends Answer, R>(
  app: App<A, R>,
  history: History,
  reference: Backend<A, R>,
  subject: Backend<A, R>,
  tick?: Way["tick"],
): Promise<Verdict> {
  const [ours = [], theirs = []] = await play([reference, subject], history, { tick });

  return judgeInAnyOrder(app, history, reference, ours, theirs, tick);
}

export async function judgeInAnyOrder<A extends Answer, R>(
  app: App<A, R>,
  history: History,
  reference: Backend<A, R>,
  ours: readonly Moment<A, R>[],
  theirs: readonly Moment<A, R>[],
  tick?: Way["tick"],
): Promise<Verdict> {
  const first = judge(app, history, ours, theirs);

  if (first.parted === null || history.every((step) => step.isTogether !== true)) return first;

  const others = await inSequence(["forward", "backward"] as const, async (order) => {
    const [again = []] = await play([reference], history, { order, tick });

    return judge(app, history, again, theirs);
  });

  return others.find((other) => other.parted === null) ?? first;
}
