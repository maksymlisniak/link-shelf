import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import { and, eq, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { getDb } from "../db/db";
import {
  links,
  linkScrapes,
  scrapeCleanup,
  firecrawlReservations,
} from "../db/schema";
import { scrapePage, ScrapeError } from "./firecrawl";
import type { EnrichmentJob } from "../enrichment/service";
import { dispatchEnrichment } from "../enrichment/dispatch";
import { retryDelay } from "../retry";
import { errorType, retryDetails } from "../background/logging";
import { fetchLinkMetadata, LinkFetchError } from "../links/metadata";
import { InvalidPublicUrlError } from "../links/public-url";
import { recoverExhausted } from "../background/recover-exhausted";

export type ScrapeJob = { linkId: number; userId: string; key: string };
const LEASE_SECONDS = 120;
const CLEANUP_DELAY_SECONDS = 20 * 60;
const now = () => Math.floor(Date.now() / 1000);

export async function recoverPendingScrapes(env: {
  DB: D1Database;
  SCRAPE_QUEUE: { send(job: ScrapeJob): Promise<void> };
}) {
  await recoverExhausted(env.DB, "scrape");
  const db = getDb(env.DB);
  const time = now();
  const pending = await db
    .select({ id: links.id, userId: links.userId, key: linkScrapes.scrapeKey })
    .from(linkScrapes)
    .innerJoin(links, eq(links.id, linkScrapes.linkId))
    .where(
      and(
        eq(linkScrapes.scrapeStatus, "pending"),
        isNotNull(linkScrapes.scrapeKey),
        or(
          isNull(linkScrapes.recoveryNextAt),
          lte(linkScrapes.recoveryNextAt, time),
        ),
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
    if (link.key) {
      let phase = "reserve_dispatch";
      try {
        const dispatchTime = now();
        const [marked] = await db
          .update(linkScrapes)
          .set({
            recoveryNextAt: sql`${dispatchTime} + CASE WHEN ${linkScrapes.recoveryAttempts} >= 4 THEN 21600 ELSE 900 END`,
            recoveryAttempts: sql`${linkScrapes.recoveryAttempts} + 1`,
          })
          .where(
            and(
              eq(linkScrapes.linkId, link.id),
              eq(linkScrapes.scrapeKey, link.key),
              eq(linkScrapes.scrapeStatus, "pending"),
              or(
                isNull(linkScrapes.recoveryNextAt),
                lte(linkScrapes.recoveryNextAt, dispatchTime),
              ),
              or(
                isNull(linkScrapes.scrapeLeaseUntil),
                lt(linkScrapes.scrapeLeaseUntil, dispatchTime),
              ),
              or(
                isNull(linkScrapes.scrapeRetryAt),
                lt(linkScrapes.scrapeRetryAt, dispatchTime),
              ),
            ),
          )
          .returning({ id: linkScrapes.linkId });
        if (!marked) continue;
        phase = "enqueue";
        await env.SCRAPE_QUEUE.send({
          linkId: link.id,
          userId: link.userId,
          key: link.key,
        });
      } catch (error) {
        console.error({
          event: "scrape_recovery_enqueue_failed",
          message: "Cron could not reserve or enqueue a pending scrape task.",
          phase,
          linkId: link.id,
          errorType: errorType(error),
          nextAction:
            "The task remains in D1; a later cron run can retry delivery.",
        });
        // Continue to other jobs; this job becomes eligible after its dispatch delay.
      }
    }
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
    metadataFetch?: typeof fetch;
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
    .set({
      scrapeLease: lease,
      scrapeLeaseUntil: now() + LEASE_SECONDS,
      recoveryNextAt: null,
      recoveryAttempts: 0,
    })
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
  let phase = "load_link";
  try {
    const link = await db
      .select()
      .from(links)
      .where(and(eq(links.id, job.linkId), eq(links.userId, job.userId)))
      .get();
    if (!link) return;
    phase = "metadata_fetch";
    let page: Awaited<ReturnType<typeof fetchLinkMetadata>>;
    try {
      page = await fetchLinkMetadata(link.url, env.metadataFetch ?? fetch);
    } catch (error) {
      if (error instanceof InvalidPublicUrlError)
        throw new ScrapeError("unsafe_redirect", false);
      if (error instanceof LinkFetchError)
        throw new ScrapeError(
          error.reason === "page_not_found"
            ? "metadata_page_not_found"
            : "metadata_fetch_failed",
          error.reason === "fetch_failed" || error.reason === "fetch_timeout",
        );
      throw error;
    }
    const updatedMetadata = await db
      .update(links)
      .set({
        title: page.title || link.title,
        description: page.description || link.description,
        image: page.image || link.image,
      })
      .where(
        and(
          eq(links.id, job.linkId),
          eq(links.userId, job.userId),
          sql`exists (select 1 from ${linkScrapes} where ${linkScrapes.linkId} = ${links.id} and ${linkScrapes.scrapeStatus} = 'pending' and ${linkScrapes.scrapeLease} = ${lease})`,
        ),
      )
      .returning({ id: links.id });
    if (!updatedMetadata.length) return;
    const metadataLink = {
      ...link,
      title: page.title || link.title,
      description: page.description || link.description,
      image: page.image || link.image,
    };

    phase = "configuration";
    if (!env.FIRECRAWL_API_KEY)
      throw new ScrapeError("configuration_error", false);
    const parseLimit = (value: string | undefined, fallback: number) => {
      if (value === undefined) return fallback;
      if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
        throw new ScrapeError("configuration_error", false);
      return Number(value);
    };
    const concurrency = parseLimit(env.FIRECRAWL_MAX_CONCURRENCY, 2);
    const rpm = parseLimit(env.FIRECRAWL_REQUESTS_PER_MINUTE, 10);
    phase = "provider_quota";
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
    phase = "provider_request";
    let data: Awaited<ReturnType<typeof scrapePage>>;
    try {
      data = await scrapePage(page.finalUrl, env.FIRECRAWL_API_KEY);
    } finally {
      await db
        .update(firecrawlReservations)
        .set({ activeUntil: Date.now() })
        .where(eq(firecrawlReservations.id, lease));
    }
    let image = metadataLink.image;
    if (data.metadata?.ogImage) {
      try {
        const candidate = new URL(data.metadata.ogImage, page.finalUrl);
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
    phase = "content_storage";
    await db
      .insert(scrapeCleanup)
      .values({ key: contentKey, notBefore: now() + CLEANUP_DELAY_SECONDS });
    await env.SCRAPE_CONTENT.put(contentKey, data.markdown, {
      httpMetadata: { contentType: "text/markdown; charset=utf-8" },
    });
    const completed = sql`exists (select 1 from ${linkScrapes} where ${linkScrapes.linkId} = ${links.id} and ${linkScrapes.scrapeContentKey} = ${contentKey})`;
    phase = "persistence";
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
          scrapeError: null,
        })
        .where(owned),
      db
        .update(links)
        .set({
          title: data.metadata?.title?.trim() || metadataLink.title,
          description:
            data.metadata?.description?.trim() || metadataLink.description,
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
    phase = "enrichment_dispatch";
    await dispatchEnrichment(env, {
      linkId: job.linkId,
      userId: job.userId,
      contentKey,
    });
  } catch (error) {
    const reason =
      error instanceof ScrapeError ? error.reason : "internal_error";
    const attempts = scrape.scrapeAttempts + 1;
    const retryable = !(error instanceof ScrapeError && !error.retryable);
    const delay = Math.max(
      retryDelay(scrape.scrapeAttempts),
      error instanceof ScrapeError ? (error.retryAfterSeconds ?? 0) : 0,
    );
    const code =
      error instanceof ScrapeError && error.status
        ? `${reason}:${error.status}`
        : reason;
    const retryAt = retryable ? now() + delay : null;
    const updated = await db
      .update(linkScrapes)
      .set({
        scrapeLease: null,
        scrapeLeaseUntil: null,
        scrapeStatus: retryable ? "pending" : "failed",
        scrapeAttempts: attempts,
        scrapeRetryAt: retryAt,
        scrapeError: code,
      })
      .where(owned)
      .returning({ linkId: linkScrapes.linkId });
    const message =
      reason === "unsafe_redirect"
        ? "The page redirected to a non-public URL."
        : reason === "response_too_large"
          ? "The provider response exceeded the processing size limit."
          : reason === "metadata_page_not_found"
            ? "The target page was not found or is gone."
            : reason === "metadata_fetch_failed"
              ? "Fetching page metadata or following redirects failed."
              : reason === "configuration_error"
                ? "Firecrawl credentials or request limits are not configured correctly."
                : reason === "page_not_found"
                  ? "The target page was not found or is gone."
                  : reason === "page_unavailable"
                    ? "The target page returned an error status."
                    : reason === "invalid_response"
                      ? "Firecrawl returned a response that did not match the expected structure."
                      : reason === "request_failed"
                        ? "The Firecrawl request failed or returned an error status."
                        : phase === "content_storage"
                          ? "Saving scraped content or its cleanup record failed."
                          : phase === "persistence"
                            ? "Saving the scrape result failed."
                            : phase === "enrichment_dispatch"
                              ? "The scrape completed but preparing AI enrichment failed."
                              : "Scrape processing failed for an unclassified reason.";
    console.error({
      event: "scrape_processing_failed",
      message,
      linkId: job.linkId,
      phase,
      reason,
      errorType: errorType(error),
      statusSource:
        error instanceof ScrapeError && error.status
          ? reason === "page_not_found" || reason === "page_unavailable"
            ? "target_page"
            : "firecrawl"
          : undefined,
      httpStatus: error instanceof ScrapeError ? error.status : undefined,
      ...retryDetails(retryable, delay, retryAt, attempts, null),
      nextAction: !updated.length
        ? "Task state was not updated because the lease was lost, the task completed, or the task was removed."
        : retryable
          ? "Cron recovery can retry after the recorded time."
          : "Automatic retries stopped; inspect the cause before manually retrying.",
      stateUpdated: updated.length > 0,
    });
  }
}
