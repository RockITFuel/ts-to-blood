import { Pool } from "pg";
import { MailClient } from "postmark";
import { withRole } from "./guards.ts";
import { procedure } from "./rpc.ts";

const pool = new Pool();

const mail = new MailClient("made-up");

export interface Audit {
  note(text: string): void;
}

const notify = async (to: string) => {
  await mail.send({ to, text: "Your order is on its way." });
};

export const ordersRouter = (audit: Audit) => ({
  ship: procedure.use(withRole("clerk")).handler(async ({ input }) => {
    await pool.query("update orders set shipped = true where id = $1", [input.orderId]);
    await notify(input.to);
    await fetch("https://carrier.example/labels", { method: "POST" });
    audit.note(input.orderId);

    return { orderId: input.orderId };
  }),

  find: procedure.use(withRole("clerk")).handler(async ({ input }) => {
    const found = await pool.query("select id from orders where id = $1", [input.orderId]);

    return found.rows;
  }),
});
