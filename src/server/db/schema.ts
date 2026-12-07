import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const links = sqliteTable(
  "links",
  {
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
  },
  (table) => [
    index("links_user_created_idx").on(table.userId, table.createdAt, table.id),
  ],
);

export const linkScrapes = sqliteTable("link_scrapes", {
  linkId: integer("link_id")
    .primaryKey()
    .references(() => links.id, { onDelete: "cascade" }),
  scrapeStatus: text("scrape_status").notNull().default("not_requested"),
  scrapeKey: text("scrape_key"),
  scrapeAttempts: integer("scrape_attempts").notNull().default(0),
  scrapeRetryAt: integer("scrape_retry_at"),
  scrapeLease: text("scrape_lease"),
  scrapeLeaseUntil: integer("scrape_lease_until"),
  scrapeContentKey: text("scrape_content_key"),
  scrapedAt: integer("scraped_at", { mode: "timestamp" }),
});

export type Link = typeof links.$inferSelect;
export type NewLink = typeof links.$inferInsert;

export const scrapeCleanup = sqliteTable("scrape_cleanup", {
  key: text("key").primaryKey(),
  notBefore: integer("not_before").notNull(),
});

export const firecrawlReservations = sqliteTable("firecrawl_reservations", {
  id: text("id").primaryKey(),
  startedAt: integer("started_at").notNull(),
  activeUntil: integer("active_until").notNull(),
});
