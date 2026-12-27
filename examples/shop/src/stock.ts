import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { boolean, pgTable, text } from "drizzle-orm/pg-core";

/** The same orders through Drizzle, for the capture of an app that builds its queries. */

export const orders = pgTable("orders", {
  id: text("id").primaryKey(),
  shipped: boolean("shipped").notNull(),
});

export const shippedOf = (database: NodePgDatabase, id: string) =>
  database.select({ shipped: orders.shipped }).from(orders).where(eq(orders.id, id));

export const listed = (database: NodePgDatabase, id: string, shipped?: boolean) =>
  database
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.id, id), shipped === undefined ? undefined : eq(orders.shipped, shipped)));

export const unship = (database: NodePgDatabase, id: string) =>
  database.update(orders).set({ shipped: false }).where(eq(orders.id, id));

export const openOnly = (database: NodePgDatabase, id: string, shipped?: boolean) => {
  const where = shipped === undefined ? eq(orders.id, id) : eq(orders.shipped, shipped);

  return database.select({ id: orders.id }).from(orders).where(where);
};
