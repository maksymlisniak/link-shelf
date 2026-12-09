import type { D1Database } from "@cloudflare/workers-types";
import { and, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import { getDb } from "../db/db";
import { linkEnrichments, links } from "../db/schema";
import type { EnrichmentJob } from "./service";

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
  try {
    const pending = await db.get(
      sql`SELECT link_id FROM link_enrichments WHERE link_id = ${job.linkId} AND content_key = ${job.contentKey} AND status = 'pending'`,
    );
    if (pending) await env.ENRICH_QUEUE.send({ kind: "enrichment", ...job });
  } catch {
    console.error({ event: "ai_enrichment_enqueue_failed" });
  }
}

export async function recoverPendingEnrichments(env: {
  DB: D1Database;
  ENRICH_QUEUE: Queue;
}) {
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
          isNull(linkEnrichments.leaseUntil),
          lt(linkEnrichments.leaseUntil, time),
        ),
        or(isNull(linkEnrichments.retryAt), lte(linkEnrichments.retryAt, time)),
      ),
    )
    .orderBy(links.createdAt, links.id)
    .limit(100);
  for (const job of pending)
    await env.ENRICH_QUEUE.send({ kind: "enrichment", ...job });
}
