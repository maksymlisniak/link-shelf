import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import { and, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { getDb } from "../db/db";
import {
  links,
  linkScrapes,
  scrapeCleanup,
  firecrawlReservations,
} from "../db/schema";
import { scrapePage, ScrapeError } from "./firecrawl";
import type { EnrichmentJob } from "../enrichment/service";

export type ScrapeJob = { linkId: number; userId: string; key: string };
const LEASE_SECONDS = 120;
const CLEANUP_DELAY_SECONDS = 20 * 60;
const now = () => Math.floor(Date.now() / 1000);

export async function recoverPendingScrapes(env: {
  DB: D1Database;
  SCRAPE_QUEUE: { send(job: ScrapeJob): Promise<void> };
}) {
  const pending = await getDb(env.DB)
    .select({ id: links.id, userId: links.userId, key: linkScrapes.scrapeKey })
    .from(linkScrapes)
    .innerJoin(links, eq(links.id, linkScrapes.linkId))
    .where(
      and(
        eq(linkScrapes.scrapeStatus, "pending"),
        isNotNull(linkScrapes.scrapeKey),
        or(
          isNull(linkScrapes.scrapeLeaseUntil),
          lt(linkScrapes.scrapeLeaseUntil, now()),
        ),
        or(
          isNull(linkScrapes.scrapeRetryAt),
          lt(linkScrapes.scrapeRetryAt, now()),
        ),
      ),
    )
    .orderBy(links.createdAt, links.id)
    .limit(100);
  for (const link of pending)
    if (link.key)
      await env.SCRAPE_QUEUE.send({
        linkId: link.id,
        userId: link.userId,
        key: link.key,
      });
}

export async function cleanupScrapeObjects(env: {
  DB: D1Database;
  SCRAPE_CONTENT: R2Bucket;
}) {
  const db = getDb(env.DB);
  const candidates = await db
    .select()
    .from(scrapeCleanup)
    .where(lt(scrapeCleanup.notBefore, now()))
    .limit(100);
  for (const candidate of candidates) {
    const referenced = await db
      .select({ id: linkScrapes.linkId })
      .from(linkScrapes)
      .where(eq(linkScrapes.scrapeContentKey, candidate.key))
      .get();
    if (referenced) {
      await db
        .delete(scrapeCleanup)
        .where(
          and(
            eq(scrapeCleanup.key, candidate.key),
            sql`exists (select 1 from ${linkScrapes} where ${linkScrapes.scrapeContentKey} = ${candidate.key})`,
          ),
        );
      continue;
    }
    await env.SCRAPE_CONTENT.delete(candidate.key);
    await db.delete(scrapeCleanup).where(eq(scrapeCleanup.key, candidate.key));
  }
}

export async function processScrape(
  job: ScrapeJob,
  env: {
    DB: D1Database;
    SCRAPE_CONTENT: R2Bucket;
    FIRECRAWL_API_KEY: string;
    FIRECRAWL_MAX_CONCURRENCY?: string;
    FIRECRAWL_REQUESTS_PER_MINUTE?: string;
    ENRICH_QUEUE?: { send(job: EnrichmentJob): Promise<void> };
  },
) {
  const db = getDb(env.DB);
  const condition = and(
    eq(linkScrapes.linkId, job.linkId),
    eq(linkScrapes.scrapeKey, job.key),
    sql`exists (select 1 from ${links} where ${links.id} = ${linkScrapes.linkId} and ${links.userId} = ${job.userId})`,
  );
  const lease = crypto.randomUUID();
  const [scrape] = await db
    .update(linkScrapes)
    .set({ scrapeLease: lease, scrapeLeaseUntil: now() + LEASE_SECONDS })
    .where(
      and(
        condition,
        eq(linkScrapes.scrapeStatus, "pending"),
        or(
          isNull(linkScrapes.scrapeLeaseUntil),
          lt(linkScrapes.scrapeLeaseUntil, now()),
        ),
        or(
          isNull(linkScrapes.scrapeRetryAt),
          lt(linkScrapes.scrapeRetryAt, now()),
        ),
      ),
    )
    .returning();
  if (!scrape) return;
  const owned = and(
    condition,
    eq(linkScrapes.scrapeStatus, "pending"),
    eq(linkScrapes.scrapeLease, lease),
  );
  const contentKey = `${job.key}/${lease}`;
  try {
    const link = await db
      .select()
      .from(links)
      .where(and(eq(links.id, job.linkId), eq(links.userId, job.userId)))
      .get();
    if (!link) return;
    if (!env.FIRECRAWL_API_KEY) throw new Error("Firecrawl is not configured");
    const parseLimit = (value: string | undefined, fallback: number) => {
      if (value === undefined) return fallback;
      if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
        throw new Error("Invalid Firecrawl limit");
      return Number(value);
    };
    const concurrency = parseLimit(env.FIRECRAWL_MAX_CONCURRENCY, 2);
    const rpm = parseLimit(env.FIRECRAWL_REQUESTS_PER_MINUTE, 10);
    const timestamp = Date.now();
    await db
      .delete(firecrawlReservations)
      .where(
        and(
          lt(firecrawlReservations.startedAt, timestamp - 60000),
          lt(firecrawlReservations.activeUntil, timestamp),
        ),
      );
    const reservation = await db.get<{
      id: string;
    }>(sql`INSERT INTO firecrawl_reservations (id, started_at, active_until)
      SELECT ${lease}, ${timestamp}, ${timestamp + 120000}
      WHERE (SELECT count(*) FROM firecrawl_reservations WHERE started_at > ${timestamp - 60000}) < ${rpm}
      AND (SELECT count(*) FROM firecrawl_reservations WHERE active_until > ${timestamp}) < ${concurrency}
      RETURNING id`);
    if (!reservation) {
      await db
        .update(linkScrapes)
        .set({
          scrapeLease: null,
          scrapeLeaseUntil: null,
          scrapeRetryAt: now() + 60,
        })
        .where(owned);
      return;
    }
    let data: Awaited<ReturnType<typeof scrapePage>>;
    try {
      data = await scrapePage(link.url, env.FIRECRAWL_API_KEY);
    } finally {
      await db
        .update(firecrawlReservations)
        .set({ activeUntil: Date.now() })
        .where(eq(firecrawlReservations.id, lease));
    }
    let image = link.image;
    if (data.metadata?.ogImage) {
      try {
        const candidate = new URL(data.metadata.ogImage, link.url);
        if (
          (candidate.protocol === "https:" || candidate.protocol === "http:") &&
          !candidate.username &&
          !candidate.password
        )
          image = candidate.href;
      } catch {
        /* Keep the existing image. */
      }
    }
    await db
      .insert(scrapeCleanup)
      .values({ key: contentKey, notBefore: now() + CLEANUP_DELAY_SECONDS });
    await env.SCRAPE_CONTENT.put(contentKey, data.markdown, {
      httpMetadata: { contentType: "text/markdown; charset=utf-8" },
    });
    const completed = sql`exists (select 1 from ${linkScrapes} where ${linkScrapes.linkId} = ${links.id} and ${linkScrapes.scrapeContentKey} = ${contentKey})`;
    await db.batch([
      db
        .update(linkScrapes)
        .set({
          scrapeStatus: "complete",
          scrapeContentKey: contentKey,
          scrapedAt: new Date(),
          scrapeLease: null,
          scrapeLeaseUntil: null,
          scrapeRetryAt: null,
        })
        .where(owned),
      db
        .update(links)
        .set({
          title: data.metadata?.title?.trim() || link.title,
          description: data.metadata?.description?.trim() || link.description,
          image,
        })
        .where(
          and(
            eq(links.id, job.linkId),
            eq(links.userId, job.userId),
            completed,
          ),
        ),
      db
        .delete(scrapeCleanup)
        .where(
          and(
            eq(scrapeCleanup.key, contentKey),
            sql`exists (select 1 from ${linkScrapes} where ${linkScrapes.scrapeContentKey} = ${contentKey})`,
          ),
        ),
    ]);
    await db.run(sql`INSERT INTO link_enrichments (link_id, content_key) SELECT link_id, scrape_content_key FROM link_scrapes WHERE link_id = ${job.linkId} AND scrape_content_key = ${contentKey} ON CONFLICT(link_id) DO NOTHING`);
    if (env.ENRICH_QUEUE) {
      try {
        const pending = await db.get(sql`SELECT link_id FROM link_enrichments WHERE link_id = ${job.linkId} AND content_key = ${contentKey} AND status = 'pending'`);
        if (pending) await env.ENRICH_QUEUE.send({ kind: "enrichment", linkId: job.linkId, userId: job.userId, contentKey });
      } catch {
        console.error({ event: "ai_enrichment_enqueue_failed" });
      }
    }
  } catch (error) {
    const permanent = error instanceof ScrapeError && !error.retryable;
    const delay = Math.min(
      60 * 2 ** Math.min(scrape.scrapeAttempts, 9),
      6 * 60 * 60,
    );
    await db
      .update(linkScrapes)
      .set({
        scrapeLease: null,
        scrapeLeaseUntil: null,
        scrapeStatus: permanent ? "failed" : "pending",
        scrapeAttempts: scrape.scrapeAttempts + 1,
        scrapeRetryAt: permanent ? null : now() + delay,
      })
      .where(owned);
    console.error({
      event: "scrape_processing_failed",
      reason: error instanceof ScrapeError ? error.reason : "internal_error",
      retryable: !permanent,
    });
  }
}
