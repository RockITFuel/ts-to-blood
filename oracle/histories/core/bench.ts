import { Predicate } from "effect";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { History } from "./history.ts";
import {
  compareOn,
  judgeInAnyOrder,
  play,
  type Answer,
  type App,
  type Backend,
  type Moment,
  type Verdict,
  type Way,
} from "./play.ts";

/**
 * Keeps two running backends for as many histories as are asked, one at a time. Vitest runs beside it, in Node, and asks over
 * HTTP: starting the servers costs much more than a history, and a change in a test does not start them again.
 */

/** One history that was played, in the order in which they came. */
export interface Played {
  readonly history: History;
  readonly verdict: Verdict;
  readonly milliseconds: number;
}

export interface Bench {
  readonly address: string;
  /** What was played since the last `clear`. While a failure is made smaller, each that still fails is smaller than the last. */
  readonly played: () => readonly Played[];
  readonly clear: () => void;
  readonly close: () => Promise<void>;
}

async function textOf(request: IncomingMessage): Promise<string> {
  const parts: Buffer[] = [];

  for await (const part of request) parts.push(Buffer.from(part));

  return Buffer.concat(parts).toString("utf8");
}

const listen = (server: Server) =>
  new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();

      if (address === null || Predicate.isString(address)) reject(new Error("no port"));
      else resolve(address.port);
    });
  });

/** Without `ask` the subject answers in the process that asks, and only its rows are here. */
export type Subject<A extends Answer, R> = Omit<Backend<A, R>, "ask"> &
  Partial<Pick<Backend<A, R>, "ask">>;

export async function openBench<A extends Answer, R>(
  app: App<A, R>,
  reference: Backend<A, R>,
  subject: Subject<A, R>,
  tick: NonNullable<Way["tick"]> = () => undefined,
  /** What an app's own subject has to ask beside this, by its path. */
  more: Readonly<Record<string, (text: string) => Promise<object | null>>> = {},
): Promise<Bench> {
  let played: Played[] = [];
  let last: Promise<object | null> = Promise.resolve(null);
  /** What the reference did, by history: a mutation run asks the same ones for every mutant. */
  const known = new Map<string, readonly Moment<A, R>[]>();

  const answers = {
    ...more,
    "/compare": (text: string) => {
      const history: History = JSON.parse(text);
      const { ask } = subject;

      if (ask === undefined) throw new Error("the subject of this bench runs with who asks");

      return timed(history, () => compareOn(app, history, reference, { ...subject, ask }, tick));
    },
    "/restore": async () => {
      await subject.restore();

      return null;
    },
    "/written": async () => ({ rows: await subject.written() }),
    "/tick": async (text: string) => {
      await tick(Number(text));

      return null;
    },
    "/judge": (text: string) => {
      const sent: { readonly history: History; readonly subject: readonly Moment<A, R>[] } =
        JSON.parse(text);

      return timed(sent.history, async () => {
        const key = JSON.stringify(sent.history);

        const [ours = []] = known.has(key)
          ? [known.get(key)]
          : await play([reference], sent.history, { tick });

        known.set(key, ours);

        return judgeInAnyOrder(app, sent.history, reference, ours, sent.subject, tick);
      });
    },
  };

  async function timed(history: History, work: () => Promise<Verdict>): Promise<Verdict> {
    const start = performance.now();
    const verdict = await work();

    played.push({ history, verdict, milliseconds: performance.now() - start });

    return verdict;
  }

  const server = createServer((request, response) => {
    const answer = async () => {
      const text = await textOf(request);
      const work = new Map(Object.entries(answers)).get(request.url ?? "");

      if (work === undefined) throw new Error(`nothing is at ${request.url}`);

      // Two histories at the same moment would meet each other's rows.
      const own: Promise<object | null> = last.then(async () => work(text));

      last = own.catch(() => null);

      return own;
    };

    const respond = async () => {
      try {
        response.end(JSON.stringify(await answer()));
      } catch (error) {
        response.statusCode = 500;
        response.end(error instanceof Error ? (error.stack ?? error.message) : String(error));
      }
    };

    void respond();
  });

  const port = await listen(server);

  return {
    address: `http://127.0.0.1:${port}`,
    played: () => played,
    clear: () => {
      played = [];
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
