import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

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
  scrapeError: text("scrape_error"),
  scrapeRetryAt: integer("scrape_retry_at"),
  recoveryNextAt: integer("recovery_next_at"),
  recoveryAttempts: integer("recovery_attempts").notNull().default(0),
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

export const linkEnrichments = sqliteTable("link_enrichments", {
  linkId: integer("link_id")
    .primaryKey()
    .references(() => links.id, { onDelete: "cascade" }),
  contentKey: text("content_key").notNull(),
  status: text("status").notNull().default("pending"),
  summary: text("summary"),
  keyPoints: text("key_points", { mode: "json" }).$type<string[]>(),
  readingMinutes: integer("reading_minutes"),
  promptVersion: text("prompt_version"),
  lease: text("lease"),
  leaseUntil: integer("lease_until"),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  retryAt: integer("retry_at"),
  recoveryNextAt: integer("recovery_next_at"),
  recoveryAttempts: integer("recovery_attempts").notNull().default(0),
});
export const tags = sqliteTable(
  "tags",
  {
    id: integer("id").primaryKey(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    normalized: text("normalized").notNull(),
  },
  (table) => [
    uniqueIndex("tags_user_normalized_idx").on(table.userId, table.normalized),
  ],
);
export const linkTags = sqliteTable(
  "link_tags",
  {
    linkId: integer("link_id")
      .notNull()
      .references(() => links.id, { onDelete: "cascade" }),
    tagId: integer("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (table) => [
    uniqueIndex("link_tags_unique_idx").on(table.linkId, table.tagId),
  ],
);
export const aiDailyUsage = sqliteTable("ai_daily_usage", {
  day: text("day").primaryKey(),
  requests: integer("requests").notNull().default(0),
});

// Empty user_id preserves aggregate counts from before per-user accounting.
export const aiUserDailyUsage = sqliteTable(
  "ai_user_daily_usage",
  {
    day: text("day").notNull(),
    userId: text("user_id").notNull(),
    requests: integer("requests").notNull().default(0),
  },
  (table) => [
    uniqueIndex("ai_user_daily_usage_day_user_idx").on(table.day, table.userId),
  ],
);

// A durable receipt for each DLQ message; payloads are deliberately not stored.
export const deadLetterReceipts = sqliteTable(
  "dead_letter_receipts",
  {
    id: text("id").primaryKey(),
    queue: text("queue").notNull(),
    messageId: text("message_id").notNull(),
    task: text("task").notNull(),
    linkId: integer("link_id"),
    jobFingerprint: text("job_fingerprint"),
    receivedAt: integer("received_at")
      .notNull()
      .default(sql`(unixepoch())`),
    reviewedAt: integer("reviewed_at"),
  },
  (table) => [
    uniqueIndex("dead_letter_receipts_message_idx").on(
      table.queue,
      table.messageId,
    ),
    index("dead_letter_receipts_reviewed_idx").on(
      table.reviewedAt,
      table.receivedAt,
    ),
  ],
);
