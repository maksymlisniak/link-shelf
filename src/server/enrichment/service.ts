import { and, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import { getDb } from "../db/db";
import { linkEnrichments, links } from "../db/schema";
import { generateEnrichment } from "./generate";
import { classifyEnrichmentError } from "./errors";
import { MAX_ATTEMPTS, nextUtcDay, retryDelay } from "../retry";

export type EnrichmentJob = {
  kind: "enrichment";
  linkId: number;
  userId: string;
  contentKey: string;
};
type Env = {
  DB: D1Database;
  SCRAPE_CONTENT: R2Bucket;
  AI?: { run(model: string, input: unknown): Promise<unknown> };
  AI_DAILY_REQUEST_LIMIT?: string;
};
const now = () => Math.floor(Date.now() / 1000);

// A delay means the queue should redeliver; null means the message is complete.
export async function processEnrichment(
  job: EnrichmentJob,
  env: Env,
): Promise<number | null> {
  const db = getDb(env.DB);
  const time = now();
  const lease = crypto.randomUUID();
  const condition = and(
    eq(linkEnrichments.linkId, job.linkId),
    eq(linkEnrichments.contentKey, job.contentKey),
    eq(linkEnrichments.status, "pending"),
    sql`exists (select 1 from ${links} where ${links.id} = ${job.linkId} and ${links.userId} = ${job.userId})`,
  );
  const [claimed] = await db
    .update(linkEnrichments)
    .set({ lease, leaseUntil: time + 300 })
    .where(
      and(
        condition,
        or(
          isNull(linkEnrichments.leaseUntil),
          lt(linkEnrichments.leaseUntil, time),
        ),
        or(isNull(linkEnrichments.retryAt), lte(linkEnrichments.retryAt, time)),
      ),
    )
    .returning();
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
    const limit =
      configured &&
      /^[1-9]\d*$/.test(configured) &&
      Number.isSafeInteger(Number(configured))
        ? Number(configured)
        : 5;
    const day = new Date().toISOString().slice(0, 10);
    phase = "quota";
    const reserved = await db.get<{ requests: number }>(
      sql`INSERT INTO ai_user_daily_usage (day, user_id, requests) SELECT ${day}, ${job.userId}, 1 WHERE COALESCE((SELECT requests FROM ai_daily_usage WHERE day = ${day}), 0) < ${limit} ON CONFLICT(day, user_id) DO UPDATE SET requests = ai_user_daily_usage.requests + 1 WHERE ai_user_daily_usage.requests < 15 RETURNING requests`,
    );
    if (!reserved) {
      const tomorrow = nextUtcDay();
      await db
        .update(linkEnrichments)
        .set({
          lease: null,
          leaseUntil: null,
          retryAt: tomorrow,
          lastError: "local_quota",
        })
        .where(owned);
      return null;
    }
    phase = "ai";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
      generateEnrichment(markdown, [], env.AI),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("AI timeout")), 240000);
      }),
    ]).finally(() => clearTimeout(timer));
    phase = "persistence";
    const isOwned =
      "EXISTS (SELECT 1 FROM link_enrichments WHERE link_id = ? AND content_key = ? AND status = 'pending' AND lease = ? AND lease_until >= unixepoch())";
    const fence = [job.linkId, job.contentKey, lease];
    const statements = [];
    for (const name of new Set(
      result.tags.map((tag) => tag.trim()).filter(Boolean),
    )) {
      const normalized = name.toLocaleLowerCase("en-US");
      statements.push(
        env.DB.prepare(
          `INSERT INTO tags (user_id, name, normalized) SELECT ?, ?, ? WHERE ${isOwned} ON CONFLICT(user_id, normalized) DO NOTHING`,
        ).bind(job.userId, name, normalized, ...fence),
      );
      statements.push(
        env.DB.prepare(
          `INSERT INTO link_tags (link_id, tag_id) SELECT ?, id FROM tags WHERE user_id = ? AND normalized = ? AND ${isOwned} ON CONFLICT(link_id, tag_id) DO NOTHING`,
        ).bind(job.linkId, job.userId, normalized, ...fence),
      );
    }
    statements.push(
      env.DB.prepare(
        `UPDATE link_enrichments SET status = 'complete', summary = ?, key_points = ?, reading_minutes = ?, prompt_version = ?, lease = NULL, lease_until = NULL, retry_at = NULL, last_error = NULL WHERE link_id = ? AND content_key = ? AND lease = ? AND lease_until >= unixepoch()`,
      ).bind(
        result.summary,
        JSON.stringify(result.keyPoints),
        result.readingMinutes,
        result.promptVersion,
        ...fence,
      ),
    );
    await env.DB.batch(statements);
    return null;
  } catch (error) {
    const failure = classifyEnrichmentError(error, phase);
    const attempts = claimed.attempts + 1;
    const quota = failure.kind === "daily_quota";
    const retryable =
      quota || (failure.kind === "temporary" && attempts < MAX_ATTEMPTS);
    const delay = quota
      ? Math.max(1, nextUtcDay() - now())
      : retryDelay(claimed.attempts);
    const code = failure.code
      ? `${failure.reason}:${failure.code}`
      : failure.reason;
    await db
      .update(linkEnrichments)
      .set({
        lease: null,
        leaseUntil: null,
        status: retryable ? "pending" : "failed",
        attempts: quota ? claimed.attempts : attempts,
        retryAt: retryable ? now() + delay : null,
        lastError: code,
      })
      .where(owned);
    console.error({
      event: "ai_enrichment_failed",
      linkId: job.linkId,
      attempt: attempts,
      phase,
      category: failure.reason,
      providerCode: failure.code,
      retryable,
      retryDelaySeconds: retryable ? delay : null,
    });
    // Quota recovery is scheduled in D1; avoid holding a delayed queue message overnight.
    return retryable && !quota ? delay : null;
  }
}
