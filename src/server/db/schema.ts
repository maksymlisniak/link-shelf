import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const links = sqliteTable("links", {
  id: integer("id").primaryKey(),
  userId: text("user_id").notNull(),
  url: text("url").notNull(),
  title: text("title").notNull(),
  host: text("host").notNull(),
  description: text("description"),
  image: text("image"),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
}, (table) => [index("links_user_created_idx").on(table.userId, table.createdAt, table.id)]);

export type Link = typeof links.$inferSelect;
export type NewLink = typeof links.$inferInsert;
