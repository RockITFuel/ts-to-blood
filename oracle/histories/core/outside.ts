import { Predicate } from "effect";
import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import type { Json } from "./history.ts";
import type { Effect } from "./play.ts";

/**
 * The world around a server that is compared: its clock, and everything that it sends out. The server itself stays as it is on
 * disk. `native/controlled.c` is loaded in front of it, gives it the time of a file, and refuses every connection to another
 * machine. What an app does send goes to a capture on this machine, by the address that the app reads from its settings.
 */

const HERE = join(import.meta.dirname, "..");

/** Builds the library once for each state of its source. */
function libraryOf(cache: string): string {
  const source = join(HERE, "native/controlled.c");
  const library = join(cache, `controlled-${Math.trunc(statSync(source).mtimeMs)}.so`);

  if (existsSync(library)) return library;

  mkdirSync(cache, { recursive: true });
  const making = `${library}.${process.pid}`;

  execFileSync("clang", ["-shared", "-fPIC", "-O1", "-o", making, source, "-ldl"]);
  renameSync(making, library);

  return library;
}

/** One way out that an app has: how a request to it is told from another, and what is worth comparing in it. */
export interface Channel {
  readonly name: string;
  readonly isMine: (method: string, path: string) => boolean;
  readonly read: (body: string, path: string) => { readonly to: string; readonly content: Json };
  /** What the service would have said. */
  readonly reply: { readonly status: number; readonly body: Json };
}

export interface Outside {
  /** What the server gets as the address of every service that it may call. */
  readonly address: string;
  /** For the environment of the server. */
  readonly environment: Readonly<Record<string, string>>;
  readonly sent: () => Promise<readonly Effect[]>;
  /** Forgets what was sent, at the start of a history. What went out while the server started is no part of one. */
  readonly restore: () => void;
  readonly close: () => Promise<void>;
}

const linesOf = (file: string): readonly string[] =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => line !== "")
    : [];

/** `clock`: of `openClock`, for servers that have to live in the same moment. */
export async function openOutside(
  name: string,
  channels: readonly Channel[],
  cache: string,
  clock?: Clock,
): Promise<Outside> {
  mkdirSync(cache, { recursive: true });
  const escapes = join(cache, `escapes-${name}-${process.pid}`);
  let sent: Effect[] = [];
  let uncaptured: string[] = [];
  let earlier = 0;

  rmSync(escapes, { force: true });

  const server = createServer((request, response) => {
    const parts: Buffer[] = [];
    const [method, path] = [request.method ?? "", request.url ?? ""];

    request.on("data", (part: Buffer) => parts.push(part));
    request.on("end", () => {
      const channel = channels.find((one) => one.isMine(method, path));

      if (channel === undefined) {
        uncaptured.push(`${method} ${path}`);
        response.statusCode = 502;
        response.end();

        return;
      }

      const body = Buffer.concat(parts).toString("utf8");

      sent.push({ channel: channel.name, ...channel.read(body, path) });
      response.statusCode = channel.reply.status;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(channel.reply.body));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const at = server.address();

  if (at === null || Predicate.isString(at)) throw new Error("the capture has no port");

  const guarded = { LD_PRELOAD: libraryOf(cache), HISTORIES_ESCAPES: escapes };

  return {
    address: `http://127.0.0.1:${at.port}`,
    environment: clock === undefined ? guarded : { ...guarded, HISTORIES_CLOCK: clock.file },
    sent: () => {
      const all = [...uncaptured, ...linesOf(escapes).slice(earlier)];

      if (all.length > 0)
        return Promise.reject(
          new Error(
            `${name} called a place that nobody captures, and it was refused: ${all.join("; ")}`,
          ),
        );

      return Promise.resolve([...sent]);
    },
    restore: () => {
      sent = [];
      uncaptured = [];
      earlier = linesOf(escapes).length;
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      rmSync(escapes, { force: true });
    },
  };
}

export interface Clock {
  readonly file: string;
  /** From here on every program with this clock sees this moment, and time stands still for it. */
  readonly set: (milliseconds: number) => void;
  /** Back to the real time, for a server that starts or stops. */
  readonly free: () => void;
  readonly close: () => void;
}

export function openClock(cache: string): Clock {
  mkdirSync(cache, { recursive: true });
  const file = join(cache, `clock-${process.pid}`);
  const at = openSync(file, "w+");
  const bytes = Buffer.alloc(8);

  const write = (nanoseconds: bigint) => {
    bytes.writeBigInt64LE(nanoseconds);
    writeSync(at, bytes, 0, bytes.length, 0);
  };

  write(0n);

  return {
    file,
    set: (milliseconds) => write(BigInt(Math.trunc(milliseconds)) * 1_000_000n),
    free: () => write(0n),
    close: () => {
      closeSync(at);
      rmSync(file, { force: true });
    },
  };
}

/** One second for each step. The base has to be the same for every history of a run, or one would not be the same again. */
export const ticking =
  (clock: Clock, base: number) =>
  (step: number): void =>
    clock.set(base + step * 1_000);
