import { sql } from "drizzle-orm";
import { eq, and, type SQL } from "drizzle-orm";
import { boolean, integer, pgTable, text } from "drizzle-orm/pg-core";
import * as older from "drizzle-orm-0-45";
import * as olderTables from "drizzle-orm-0-45/pg-core";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { NodePgDatabase as OlderDatabase } from "drizzle-orm-0-45/node-postgres";
import type { Pool } from "pg";

/** A made-up shop: small functions with every way that a query gets to Postgres. */

export const SEED = `
  create table shelf (id integer primary key, name text not null, open boolean not null);
  create table jar (id integer primary key, shelf_id integer not null references shelf, label text not null);
  insert into shelf values (1, 'top', true), (2, 'low', false);
  insert into jar values (1, 1, 'plum'), (2, 1, 'pear'), (3, 2, 'fig');`;

export const shelf = pgTable("shelf", {
  id: integer("id").primaryKey(),
  name: text("name").notNull(),
  open: boolean("open").notNull(),
});

const jar = pgTable("jar", {
  id: integer("id").primaryKey(),
  shelfId: integer("shelf_id").notNull(),
  label: text("label").notNull(),
});

const olderShelf = olderTables.pgTable("shelf", {
  id: olderTables.integer("id").primaryKey(),
  name: olderTables.text("name").notNull(),
});

export async function jarsOn(database: NodePgDatabase, shelfId: number, label?: string) {
  const where: (SQL | undefined)[] = [eq(jar.shelfId, shelfId)];

  if (label !== undefined) where.push(eq(jar.label, label));

  return database
    .select({ id: jar.id })
    .from(jar)
    .where(and(...where));
}

/** Everything or nothing: a shelf that is not there undoes the new name. */
export async function rename(database: NodePgDatabase, id: number, name: string, next: number) {
  return database.transaction(async (tx) => {
    await tx.update(shelf).set({ name }).where(eq(shelf.id, id));
    const [locked] = await tx.select().from(shelf).where(eq(shelf.id, next)).for("update");

    if (locked === undefined) throw new Error("no such shelf");
    await tx.insert(jar).values({ id: 9, shelfId: next, label: name });
  });
}

export const counted = (database: NodePgDatabase) =>
  database.execute(sql`select count(*) as jars from jar`);

export const straight = (pool: Pool, label: string) =>
  pool.query("select id from jar where label = $1", [label]);

export const olderNames = (database: OlderDatabase, id: number) =>
  database.select({ name: olderShelf.name }).from(olderShelf).where(older.eq(olderShelf.id, id));
