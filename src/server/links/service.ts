import type { D1Database } from "@cloudflare/workers-types";
import { and, desc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import { getDb } from "../db/db";
import {
  links,
  linkScrapes,
  linkEnrichments,
  linkTags,
  tags,
  scrapeCleanup,
} from "../db/schema";
import { parsePublicUrl } from "./public-url";

export function createLinksService(database: D1Database, userId: string) {
  return {
    async exportBookmarks() {
      return getDb(database)
        .select({
          url: links.url,
          title: links.title,
          createdAt: links.createdAt,
        })
        .from(links)
        .where(eq(links.userId, userId))
        .orderBy(desc(links.createdAt), desc(links.id))
        .limit(10001);
    },
    async save(url: string, scrapeKey?: string) {
      const requestedUrl = parsePublicUrl(url);
      const db = getDb(database);
      // D1 executes a batch on one connection in a single transaction.
      const [[saved]] = await db.batch([
        db
          .insert(links)
          .values({
            userId,
            url: requestedUrl.href,
            host: requestedUrl.host,
            title: requestedUrl.host,
            description: null,
            image: null,
          })
          .returning(),
        db.insert(linkScrapes).values({
          linkId: sql`last_insert_rowid()`,
          scrapeKey: scrapeKey ?? null,
          scrapeStatus: scrapeKey ? "pending" : "not_requested",
        }),
      ]);
      return {
        ...saved,
        scrapeStatus: scrapeKey ? "pending" : "not_requested",
        scrapeKey: scrapeKey ?? null,
      };
    },
    async list(page: number, limit: number, search = "") {
      const rows = await getDb(database)
        .select({
          ...getTableColumns(links),
          scrapeStatus: linkScrapes.scrapeStatus,
          scrapedAt: linkScrapes.scrapedAt,
          aiSummary: linkEnrichments.summary,
          aiKeyPoints: linkEnrichments.keyPoints,
          readingMinutes: linkEnrichments.readingMinutes,
          enrichmentStatus: linkEnrichments.status,
        })
        .from(links)
        .leftJoin(linkScrapes, eq(linkScrapes.linkId, links.id))
        .leftJoin(linkEnrichments, eq(linkEnrichments.linkId, links.id))
        .where(
          and(
            eq(links.userId, userId),
            search
              ? sql`${links.id} IN (SELECT rowid FROM link_search WHERE link_search MATCH ${
                  search
                    .match(/[\p{L}\p{N}]+/gu)
                    ?.map((word) => `"${word}"*`)
                    .join(" AND ") || '""'
                })`
              : undefined,
          ),
        )
        .orderBy(desc(links.createdAt), desc(links.id))
        .limit(limit + 1)
        .offset((page - 1) * limit);
      const visibleRows = rows.slice(0, limit);
      const userTags = visibleRows.length
        ? await getDb(database)
            .select({ linkId: linkTags.linkId, name: tags.name })
            .from(linkTags)
            .innerJoin(tags, eq(tags.id, linkTags.tagId))
            .where(
              and(
                eq(tags.userId, userId),
                inArray(
                  linkTags.linkId,
                  visibleRows.map((row) => row.id),
                ),
              ),
            )
        : [];
      return {
        items: visibleRows.map((row) => ({
          ...row,
          enrichmentStatus:
            row.enrichmentStatus ??
            (row.scrapeStatus === "complete" ? "pending" : null),
          tags: userTags
            .filter((tag) => tag.linkId === row.id)
            .map((tag) => tag.name),
        })),
        page,
        limit,
        hasMore: rows.length > limit,
      };
    },
    async delete(id: number) {
      const db = getDb(database);
      const condition = and(eq(links.id, id), eq(links.userId, userId));
      // The cleanup record and deletion must commit together.
      const [, deleted] = await db.batch([
        db
          .insert(scrapeCleanup)
          .select(
            db
              .select({
                key: linkScrapes.scrapeContentKey,
                notBefore: sql<number>`unixepoch()`.as("not_before"),
              })
              .from(links)
              .innerJoin(linkScrapes, eq(linkScrapes.linkId, links.id))
              .where(
                and(
                  condition,
                  sql`${linkScrapes.scrapeContentKey} IS NOT NULL`,
                ),
              ),
          )
          .onConflictDoUpdate({
            target: scrapeCleanup.key,
            set: { notBefore: sql`unixepoch()` },
          }),
        db.delete(links).where(condition).returning({ id: links.id }),
      ]);
      return deleted.length > 0;
    },
  };
}
