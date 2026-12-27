import { Agent, request } from "node:http";
import type { History } from "./history.ts";
import { play, type Answer, type Backend, type Verdict } from "./play.ts";

/** The side of Vitest. `node:http` and not `fetch`: a mutation run replaces globals of the process that it watches. */

const agent = new Agent({ keepAlive: true, maxSockets: 1 });

export const post = (url: string, body: string) =>
  new Promise<string>((resolve, reject) => {
    const sent = request(url, { method: "POST", agent }, (response) => {
      const parts: Buffer[] = [];

      response.on("data", (part: Buffer) => parts.push(part));
      response.on("error", reject);
      response.on("end", () => {
        const text = Buffer.concat(parts).toString("utf8");

        if (response.statusCode === 200) resolve(text);
        else reject(new Error(`the bench: ${text}`));
      });
    });

    sent.on("error", reject);
    sent.end(body);
  });

export async function compareAt(bench: string, history: History): Promise<Verdict> {
  const verdict: Verdict = JSON.parse(await post(`${bench}/compare`, JSON.stringify(history)));

  return verdict;
}

/**
 * For a subject that answers in this process, such as TypeScript that is being changed: it plays here, and its rows, the clock
 * and the reference are at the bench. `now` puts the clock of this process on the same moment.
 */
export async function judgeAt<A extends Answer, R>(
  bench: string,
  history: History,
  ask: Backend<A, R>["ask"],
  now: (step: number) => void,
): Promise<Verdict> {
  const subject: Backend<A, R> = {
    ask,
    written: async () => {
      const { rows }: { readonly rows: R } = JSON.parse(await post(`${bench}/written`, ""));

      return rows;
    },
    restore: async () => {
      await post(`${bench}/restore`, "");
    },
  };

  const [moments = []] = await play([subject], history, {
    tick: async (step) => {
      await post(`${bench}/tick`, String(step));
      now(step);
    },
  });

  const verdict: Verdict = JSON.parse(
    await post(`${bench}/judge`, JSON.stringify({ history, subject: moments })),
  );

  return verdict;
}
