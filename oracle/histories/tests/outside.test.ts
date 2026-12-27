import { spawn } from "node:child_process";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { History, Json } from "../core/history.ts";
import { openClock, openOutside, ticking, type Channel, type Clock } from "../core/outside.ts";
import {
  compareOn,
  type Answer,
  type App,
  type Backend,
  type Difference,
  type Effect,
} from "../core/play.ts";

/** What two servers send out is compared as their answers are, and nothing of it ever leaves this machine. */

const CACHE = join(import.meta.dirname, "../.cache/tests");

const channel = (name: string, to: string): Channel => ({
  name,
  isMine: (method, path) => method === "POST" && path === `/${name}`,
  read: (body) => {
    const content = JSON.parse(body);

    return { to: String(content[to] ?? name), content };
  },
  reply: { status: 200, body: {} },
});

const isLinux = process.platform === "linux";

let clock: Clock;

beforeAll(() => {
  if (isLinux) clock = openClock(CACHE);
});

afterAll(() => {
  if (isLinux) clock.close();
});

async function shop(name: string, fault: string) {
  const outside = await openOutside(
    name,
    [channel("mail", "to"), channel("stock", "")],
    CACHE,
    clock,
  );

  const child = spawn("node", [join(import.meta.dirname, "shop-server.mjs")], {
    env: {
      PATH: process.env["PATH"],
      ...outside.environment,
      OUTSIDE: outside.address,
      FAULT: fault,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });

  const port = await new Promise<number>((resolve) =>
    child.stdout.once("data", (text: Buffer) => resolve(Number(text.toString("utf8")))),
  );

  const post = async (path: string, body: Json): Promise<Json> => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: "POST",
      body: JSON.stringify(body),
    });

    return JSON.parse(await response.text());
  };

  const backend: Backend<Answer, Json> = {
    ask: async ({ operation, input }) => ({
      status: 200,
      body: await post(`/${operation}`, input),
    }),
    written: () => post("/rows", {}),
    sent: outside.sent,
    restore: async () => {
      await post("/restore", {});
      outside.restore();
    },
  };

  return {
    backend,
    close: async () => {
      child.kill();
      await outside.close();
    },
  };
}

const UUID = /[0-9a-f]{8}-[0-9a-f-]{27}/gu;

/** The first id that a side made is "id 1" there, wherever it stands: a mail about another order is another mail. */
function named() {
  const known: string[] = [];

  return (value: Json | readonly Effect[] | Answer) =>
    JSON.stringify(value).replaceAll(UUID, (id) => {
      if (known.includes(id) === false) known.push(id);

      return `id ${known.indexOf(id) + 1}`;
    });
}

const SHOP: App<Answer, Json> = {
  name: "shop",
  known: [],
  reasonOf: () => "",
  judge: () => {
    const [ours, theirs] = [named(), named()];

    return (_, one, other) =>
      (["answer", "rows", "sent"] as const).flatMap((place): readonly Difference[] => {
        const [left, right] = [ours(one[place]), theirs(other[place])];

        return left === right ? [] : [{ place, said: `${left} and ${right}` }];
      });
  },
};

const HISTORY: History = ["a@b.test", "c@d.test"].map((to) => ({
  operation: "order",
  as: "somebody",
  input: { to },
}));

async function compare(fault: string) {
  const [reference, subject] = [await shop("reference", ""), await shop("subject", fault)];

  try {
    return await compareOn(
      SHOP,
      HISTORY,
      reference.backend,
      subject.backend,
      ticking(clock, Date.parse("2026-01-02T03:04:05.000Z")),
    );
  } finally {
    clock.free();
    await Promise.all([reference.close(), subject.close()]);
  }
}

describe.skipIf(!isLinux).concurrent("what goes out", () => {
  test("is the same for two servers that do the same, and so is every moment, to the letter", async () => {
    expect((await compare("")).parted).toBeNull();
  });
});

describe.skipIf(!isLinux)("a server that sends otherwise is found", () => {
  test.each(["no-mail", "mail-twice", "other-person", "other-order"])("%s", async (fault) => {
    expect((await compare(fault)).parted).toMatchObject({
      index: 0,
      law: "order: 200, and sent",
    });
  });
});

describe.skipIf(!isLinux)("a call that nobody captures ends the run, and goes nowhere", () => {
  test.each([
    ["not-captured", "POST /metrics"],
    ["to-the-world", "192.0.2.1 port 80"],
    ["looks-up-a-name", "nobody.invalid, a name"],
  ])("%s", async (fault, said) => {
    await expect(compare(fault)).rejects.toThrow(
      `subject called a place that nobody captures, and it was refused: ${said}`,
    );
  });
});
