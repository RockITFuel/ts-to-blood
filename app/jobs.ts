import ts from "typescript";
import type { JobClass, JobKind } from "../config.ts";
import { outsideCall } from "./calls.ts";
import { insideOf, positionOf, type App, type Position } from "./program.ts";

/** Background work of the source: what starts by the clock, goes into a queue, comes out of one, or keeps two sides in step. */

export interface Job extends Position {
  readonly kind: JobKind;
  readonly call: string;
  /** Its first text argument for a queue, else `file#function`: what `jobs.classes` of the config is keyed by. */
  readonly name: string;
  readonly inside: string;
  readonly classed: JobClass | undefined;
}

/** Held against `Type.method` of a call, or the call as it is written. */
const KNOWN: readonly { readonly matches: RegExp; readonly kind: JobKind }[] = [
  {
    matches: /^setInterval$|cron\w*[.:] ?schedule$|^node-cron: schedule$|^CronJob$/iu,
    kind: "cron",
  },
  {
    matches: /(?:queue|boss|jobs?)\w*\.(?:add|addBulk|send|publish|enqueue\w*)$/iu,
    kind: "producer",
  },
  {
    matches: /(?:queue|boss)\w*\.(?:work|process|consume|subscribe)$|^Worker$/iu,
    kind: "consumer",
  },
  { matches: /(?:^|\.)(?:start|run)\w*Sync\w*$|SyncWorker/u, kind: "sync" },
];

/** A queue is called by its name in the source; a timer has only its place. */
function queueNameOf(
  kind: JobKind,
  node: ts.CallExpression | ts.NewExpression,
): string | undefined {
  const [first] = node.arguments ?? [];

  if (kind !== "producer" && kind !== "consumer") return undefined;

  return first !== undefined && ts.isStringLiteralLike(first) ? first.text : undefined;
}

export function jobsIn(app: App, file: ts.SourceFile): readonly Job[] {
  const starts = [...app.config.jobs.starts, ...KNOWN];
  const found: Job[] = [];

  const look = (node: ts.Node): void => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const written = node.expression.getText();
      const call = outsideCall(app, node)?.call ?? written;
      const start = starts.find(({ matches }) => matches.test(call) || matches.test(written));

      if (start !== undefined) {
        const inside = insideOf(node);
        const name = queueNameOf(start.kind, node) ?? `${app.pathOf(file)}#${inside || written}`;

        found.push({
          ...positionOf(app, node),
          kind: start.kind,
          call,
          name,
          inside,
          classed: app.config.jobs.classes[name],
        });
      }
    }

    ts.forEachChild(node, look);
  };

  look(file);

  return found;
}
