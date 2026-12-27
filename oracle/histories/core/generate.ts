import { Predicate } from "effect";
import fc from "fast-check";
import { canonical, isObject, type History, type Input, type Step } from "./history.ts";

/** One thing that people can do in an app, with the inputs that are worth trying. */
export interface Action {
  readonly operation: string;
  /** How often it is drawn, beside the others. */
  readonly weight: number;
  readonly input: fc.Arbitrary<Input>;
  /** The plainest input that is allowed. A smaller history has as much of it as the difference lets it have. */
  readonly plain: Input;
  /** What everybody asks in every run, beside `plain`: something of their own, and something of somebody else. */
  readonly asked: readonly Input[];
}

export interface Plan {
  readonly actions: readonly Action[];
  readonly people: fc.Arbitrary<string>;
  /** Somebody who may do all of it. */
  readonly plainPerson: string;
  readonly longest: number;
  /** One in so many steps is sent at the same moment as the one before it, once in a history; 0 for never. */
  readonly togetherOneIn: number;
}

function stepOf({ actions, people, togetherOneIn }: Plan): fc.Arbitrary<Step> {
  const isTogether =
    togetherOneIn === 0
      ? fc.constant(false)
      : fc.nat({ max: togetherOneIn - 1 }).map((n) => n === 0);

  return fc.oneof(
    ...actions.map(({ operation, weight, input }) => ({
      weight,
      arbitrary: fc
        .tuple(people, input, isTogether)
        .map(([as, drawn, isBeside]): Step =>
          isBeside
            ? { operation, as, input: drawn, isTogether: true }
            : { operation, as, input: drawn },
        ),
    })),
  );
}

/**
 * Without these steps, and with what later steps point at still the same: "the one before the last" becomes "the last" when the
 * last goes away. Otherwise a step that does nothing could never be left out.
 */
function without(history: History, from: number, count: number): History {
  const isGone = (index: number) => index >= from && index < from + count;

  const moved = (input: Input, at: number): Input =>
    Object.fromEntries(
      Object.entries(input).map(([key, value]) => {
        if (isObject(value) === false || Predicate.isNumber(value["back"]) === false)
          return [key, value];

        const { $made: operation, back } = value;

        const makers = history
          .flatMap((step, index) => (index < at && step.operation === operation ? [index] : []))
          .toReversed();

        const passed = makers.slice(0, back).filter(isGone).length;

        return [key, { ...value, back: back - passed }];
      }),
    );

  return history.flatMap((step, index) =>
    isGone(index) ? [] : [{ ...step, input: moved(step.input, index) }],
  );
}

/** Fewer steps first, since each of them costs requests to two servers. The end goes before the middle. */
function* shorter(history: History): Generator<History> {
  const { length } = history;

  for (let cut = Math.ceil(length / 2); cut < length; cut += Math.ceil((length - cut) / 2)) {
    yield history.slice(0, cut);

    if (cut === length - 1) break;
  }

  for (let size = Math.floor(length / 2); size > 0; size = Math.floor(size / 2))
    for (let from = 0; from + size < length; from += size) yield without(history, from, size);
}

/**
 * Two at the same moment at most once in a history. Then one after the other, in both orders, is every way in which it may
 * end, and a difference can be judged without a guess.
 */
function withOnePair(history: History): History {
  const first = history.findIndex((step, index) => index > 0 && step.isTogether === true);

  return history.map((step, index) => {
    const { isTogether: _, ...alone } = step;

    return index === first ? step : alone;
  });
}

const changed = (history: History, index: number, step: Step): History =>
  history.map((one, at) => (at === index ? step : one));

/** The same steps with less in them: what is left of an input that is not plain is what the difference needs. */
function* plainer(history: History, plan: Plan): Generator<History> {
  for (const [index, step] of history.entries()) {
    const plain = plan.actions.find((one) => one.operation === step.operation)?.plain ?? {};
    const { isTogether = false, ...alone } = step;

    if (isTogether) yield changed(history, index, alone);

    if (step.as !== plan.plainPerson)
      yield changed(history, index, { ...step, as: plan.plainPerson });

    const odd = [...new Set([...Object.keys(step.input), ...Object.keys(plain)])].filter(
      (key) => canonical(step.input[key]) !== canonical(plain[key]),
    );

    if (odd.length > 1) yield changed(history, index, { ...step, input: plain });

    for (const key of odd) {
      const { [key]: _, ...rest } = step.input;
      const value = plain[key];

      yield changed(history, index, {
        ...step,
        input: value === undefined ? rest : { ...rest, [key]: value },
      });
    }
  }
}

/**
 * The histories of an app. `fc.array` shrinks a list as if a run costs nothing: measured on a pretend server it took 96 to 158
 * histories and often left a step that did nothing. This order takes the end off first and never depends on what a run said, so
 * the seed and the path of a failure still lead to the same history.
 */
class Histories extends fc.Arbitrary<History> {
  readonly #drawn: fc.Arbitrary<Step[]>;

  constructor(private readonly plan: Plan) {
    super();
    this.#drawn = fc.array(stepOf(plan), { minLength: 1, maxLength: plan.longest, size: "max" });
  }

  generate(random: fc.Random, bias: number | undefined): fc.Value<History> {
    return new fc.Value<History>(withOnePair(this.#drawn.generate(random, bias).value), undefined);
  }

  canShrinkWithoutContext(value: unknown): value is History {
    return Array.isArray(value);
  }

  shrink(history: History): fc.Stream<fc.Value<History>> {
    const { plan } = this;

    return fc
      .stream(
        (function* () {
          yield* shorter(history);
          yield* plainer(history, plan);
        })(),
      )
      .map((one) => new fc.Value<History>(one, undefined));
  }
}

export const histories = (plan: Plan): fc.Arbitrary<History> => new Histories(plan);
