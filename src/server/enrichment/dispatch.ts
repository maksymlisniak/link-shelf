import type { D1Database } from "@cloudflare/workers-types";
import { and, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import { getDb } from "../db/db";
import { linkEnrichments, links } from "../db/schema";
import type { EnrichmentJob } from "./service";
import { errorType } from "../background/logging";
import { recoverExhausted } from "../background/recover-exhausted";

type Queue = { send(job: EnrichmentJob): Promise<void> };
type Env = { DB: D1Database; ENRICH_QUEUE?: Queue };

// A completed scrape is durable even if delivery fails; cron retries pending work.
export async function dispatchEnrichment(
  env: Env,
  job: Omit<EnrichmentJob, "kind">,
) {
  const db = getDb(env.DB);
  await db.run(
    sql`INSERT INTO link_enrichments (link_id, content_key) SELECT link_id, scrape_content_key FROM link_scrapes WHERE link_id = ${job.linkId} AND scrape_content_key = ${job.contentKey} ON CONFLICT(link_id) DO NOTHING`,
  );
  if (!env.ENRICH_QUEUE) return;
  let phase = "check_pending";
  try {
    const pending = await db.get(
      sql`SELECT link_id FROM link_enrichments WHERE link_id = ${job.linkId} AND content_key = ${job.contentKey} AND status = 'pending'`,
    );
    phase = "enqueue";
    if (pending) await env.ENRICH_QUEUE.send({ kind: "enrichment", ...job });
  } catch (error) {
    console.error({
      event: "ai_enrichment_enqueue_failed",
      message: "Could not check or enqueue AI enrichment after a scrape.",
      phase,
      errorType: errorType(error),
      linkId: job.linkId,
      nextAction: "The task remains in D1; cron can retry delivery.",
    });
  }
}

export async function recoverPendingEnrichments(env: {
  DB: D1Database;
  ENRICH_QUEUE: Queue;
}) {
  await recoverExhausted(env.DB, "enrichment");
  const db = getDb(env.DB);
  await db.run(
    sql`INSERT INTO link_enrichments (link_id, content_key) SELECT link_id, scrape_content_key FROM link_scrapes WHERE scrape_status = 'complete' AND scrape_content_key IS NOT NULL AND NOT EXISTS (SELECT 1 FROM link_enrichments WHERE link_enrichments.link_id = link_scrapes.link_id)`,
  );
  const time = Math.floor(Date.now() / 1000);
  const pending = await db
    .select({
      linkId: links.id,
      userId: links.userId,
      contentKey: linkEnrichments.contentKey,
    })
    .from(linkEnrichments)
    .innerJoin(links, eq(links.id, linkEnrichments.linkId))
    .where(
      and(
        eq(linkEnrichments.status, "pending"),
        or(
          isNull(linkEnrichments.recoveryNextAt),
          lte(linkEnrichments.recoveryNextAt, time),
        ),
        or(
          isNull(linkEnrichments.leaseUntil),
          lt(linkEnrichments.leaseUntil, time),
        ),
        or(isNull(linkEnrichments.retryAt), lte(linkEnrichments.retryAt, time)),
      ),
    )
    .orderBy(links.createdAt, links.id)
    .limit(100);
  for (const job of pending) {
    let phase = "reserve_dispatch";
    try {
      const dispatchTime = Math.floor(Date.now() / 1000);
      const [marked] = await db
        .update(linkEnrichments)
        .set({
          recoveryNextAt: sql`${dispatchTime} + CASE WHEN ${linkEnrichments.recoveryAttempts} >= 4 THEN 21600 ELSE 900 END`,
          recoveryAttempts: sql`${linkEnrichments.recoveryAttempts} + 1`,
        })
        .where(
          and(
            eq(linkEnrichments.linkId, job.linkId),
            eq(linkEnrichments.contentKey, job.contentKey),
            eq(linkEnrichments.status, "pending"),
            or(
              isNull(linkEnrichments.recoveryNextAt),
              lte(linkEnrichments.recoveryNextAt, dispatchTime),
            ),
            or(
              isNull(linkEnrichments.leaseUntil),
              lt(linkEnrichments.leaseUntil, dispatchTime),
            ),
            or(
              isNull(linkEnrichments.retryAt),
              lte(linkEnrichments.retryAt, dispatchTime),
            ),
          ),
        )
        .returning({ id: linkEnrichments.linkId });
      if (!marked) continue;
      phase = "enqueue";
      await env.ENRICH_QUEUE.send({ kind: "enrichment", ...job });
    } catch (error) {
      console.error({
        event: "ai_enrichment_recovery_enqueue_failed",
        message: "Cron could not reserve or enqueue a pending AI task.",
        phase,
        linkId: job.linkId,
        errorType: errorType(error),
        nextAction:
          "The task remains in D1; a later cron run can retry delivery.",
      });
      // Continue to other jobs; this job becomes eligible after its dispatch delay.
    }
  }
}
