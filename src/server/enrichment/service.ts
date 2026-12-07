import { and, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import { getDb } from "../db/db";
import { linkEnrichments, links } from "../db/schema";
import { generateEnrichment } from "./generate";
import { ZodError } from "zod";

export type EnrichmentJob = { kind: "enrichment"; linkId: number; userId: string; contentKey: string };
type Env = { DB: D1Database; SCRAPE_CONTENT: R2Bucket; AI?: { run(model: string, input: unknown): Promise<unknown> }; AI_DAILY_REQUEST_LIMIT?: string };
type Queue = { send(job: EnrichmentJob): Promise<void> };
const now = () => Math.floor(Date.now() / 1000);

export async function recoverPendingEnrichments(env: { DB: D1Database; ENRICH_QUEUE: Queue }) {
  const db = getDb(env.DB);
  await db.run(sql`INSERT INTO link_enrichments (link_id, content_key) SELECT link_id, scrape_content_key FROM link_scrapes WHERE scrape_status = 'complete' AND scrape_content_key IS NOT NULL AND NOT EXISTS (SELECT 1 FROM link_enrichments WHERE link_enrichments.link_id = link_scrapes.link_id)`);
  const time = now();
  const pending = await db.select({ linkId: links.id, userId: links.userId, contentKey: linkEnrichments.contentKey }).from(linkEnrichments)
    .innerJoin(links, eq(links.id, linkEnrichments.linkId))
    .where(and(eq(linkEnrichments.status, "pending"), or(isNull(linkEnrichments.leaseUntil), lt(linkEnrichments.leaseUntil, time)), or(isNull(linkEnrichments.retryAt), lte(linkEnrichments.retryAt, time))))
    .orderBy(links.createdAt, links.id).limit(100);
  for (const job of pending) await env.ENRICH_QUEUE.send({ kind: "enrichment", ...job });
}

// A delay means the queue should redeliver; null means the message is complete.
export async function processEnrichment(job: EnrichmentJob, env: Env): Promise<number | null> {
  const db = getDb(env.DB);
  const time = now();
  const lease = crypto.randomUUID();
  const condition = and(eq(linkEnrichments.linkId, job.linkId), eq(linkEnrichments.contentKey, job.contentKey), eq(linkEnrichments.status, "pending"), sql`exists (select 1 from ${links} where ${links.id} = ${job.linkId} and ${links.userId} = ${job.userId})`);
  const [claimed] = await db.update(linkEnrichments).set({ lease, leaseUntil: time + 300 })
    .where(and(condition, or(isNull(linkEnrichments.leaseUntil), lt(linkEnrichments.leaseUntil, time)), or(isNull(linkEnrichments.retryAt), lte(linkEnrichments.retryAt, time)))).returning();
  if (!claimed) return null;
  const owned = and(condition, eq(linkEnrichments.lease, lease));
  let phase = "configuration";
  try {
    if (!env.AI) throw new Error("AI binding unavailable");
    phase = "content";
    const object = await env.SCRAPE_CONTENT.get(job.contentKey);
    if (!object) throw new Error("Scraped content unavailable");
    const markdown = await object.text();
    const configured = env.AI_DAILY_REQUEST_LIMIT;
    const limit = configured && /^[1-9]\d*$/.test(configured) && Number.isSafeInteger(Number(configured)) ? Number(configured) : 5;
    const day = new Date().toISOString().slice(0, 10);
    phase = "quota";
    const reserved = await db.get<{ requests: number }>(sql`INSERT INTO ai_daily_usage (day, requests) VALUES (${day}, 1) ON CONFLICT(day) DO UPDATE SET requests = requests + 1 WHERE requests < ${limit} RETURNING requests`);
    if (!reserved) {
      const tomorrow = Math.floor(Date.parse(`${day}T00:00:00Z`) / 1000) + 86400;
      await db.update(linkEnrichments).set({ lease: null, leaseUntil: null, retryAt: tomorrow }).where(owned);
      return null;
    }
    phase = "ai";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
      generateEnrichment(markdown, [], env.AI),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("AI timeout")), 240000); }),
    ]).finally(() => clearTimeout(timer));
    phase = "persistence";
    const isOwned = "EXISTS (SELECT 1 FROM link_enrichments WHERE link_id = ? AND content_key = ? AND status = 'pending' AND lease = ? AND lease_until >= unixepoch())";
    const fence = [job.linkId, job.contentKey, lease];
    const statements = [];
    for (const name of new Set(result.tags.map((tag) => tag.trim()).filter(Boolean))) {
      const normalized = name.toLocaleLowerCase("en-US");
      statements.push(env.DB.prepare(`INSERT INTO tags (user_id, name, normalized) SELECT ?, ?, ? WHERE ${isOwned} ON CONFLICT(user_id, normalized) DO NOTHING`).bind(job.userId, name, normalized, ...fence));
      statements.push(env.DB.prepare(`INSERT INTO link_tags (link_id, tag_id) SELECT ?, id FROM tags WHERE user_id = ? AND normalized = ? AND ${isOwned} ON CONFLICT(link_id, tag_id) DO NOTHING`).bind(job.linkId, job.userId, normalized, ...fence));
    }
    statements.push(env.DB.prepare(`UPDATE link_enrichments SET status = 'complete', summary = ?, key_points = ?, reading_minutes = ?, prompt_version = ?, lease = NULL, lease_until = NULL, retry_at = NULL WHERE link_id = ? AND content_key = ? AND lease = ? AND lease_until >= unixepoch()`).bind(result.summary, JSON.stringify(result.keyPoints), result.readingMinutes, result.promptVersion, ...fence));
    await env.DB.batch(statements);
    return null;
  } catch (error) {
    const delay = Math.min(60 * 2 ** Math.min(claimed.attempts, 8), 21600);
    const retryable = claimed.attempts + 1 < 5;
    await db.update(linkEnrichments).set({ lease: null, leaseUntil: null, status: retryable ? "pending" : "failed", attempts: claimed.attempts + 1, retryAt: retryable ? now() + delay : null }).where(owned);
    const category = error instanceof ZodError ? "invalid_response" : error instanceof SyntaxError ? "invalid_json" : "processing_error";
    const providerCode = error instanceof Error ? error.message.match(/^\d{3,5}(?=:)/)?.[0] : undefined;
    console.error({ event: "ai_enrichment_failed", linkId: job.linkId, attempt: claimed.attempts + 1, phase, category, providerCode, retryable, retryDelaySeconds: retryable ? delay : null });
    return retryable ? delay : null;
  }
}
