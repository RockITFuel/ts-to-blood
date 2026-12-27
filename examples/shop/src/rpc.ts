import type { Caller } from "./guards.ts";

export type OrderId = string;

export interface Request {
  readonly input: { readonly orderId: OrderId; readonly to: string };
  readonly context: { readonly caller: Caller };
}

export interface Chain {
  use(step: (context: Request["context"]) => void): Chain;
  handler<Answer>(
    run: (request: Request) => Promise<Answer>,
  ): (request: Request) => Promise<Answer>;
}

/** Small as it is, it runs: the capture test calls the procedures of the shop for real. */
const chainOf = (steps: readonly ((context: Request["context"]) => void)[]): Chain => ({
  use: (step) => chainOf([...steps, step]),
  handler: (run) => async (request) => {
    for (const step of steps) step(request.context);

    return run(request);
  },
});

export const procedure = chainOf([]);
