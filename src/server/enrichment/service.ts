import { and, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import { getDb } from "../db/db";
import { linkEnrichments, links } from "../db/schema";
import {
  generateEnrichment,
  InvalidModelJsonError,
  ENRICHMENT_MODEL,
} from "./generate";
import { ZodError } from "zod";
import { errorType, retryDetails } from "../background/logging";
import {
  AiTimeoutError,
  ContentTooLargeError,
  classifyEnrichmentError,
} from "./errors";
import { nextUtcDay, retryDelay } from "../retry";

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
const MAX_STORED_CONTENT_BYTES = 4 * 1024 * 1024;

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
    .set({
      lease,
      leaseUntil: time + 300,
      recoveryNextAt: null,
      recoveryAttempts: 0,
    })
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
  let contentMissing = false;
  try {
    if (!env.AI) throw new Error("AI binding unavailable");
    phase = "content";
    const object = await env.SCRAPE_CONTENT.get(job.contentKey);
    if (!object) {
      contentMissing = true;
      throw new Error("Scraped content unavailable");
    }
    if (object.size > MAX_STORED_CONTENT_BYTES)
      throw new ContentTooLargeError();
    const markdown = await object.text();
    const configured = env.AI_DAILY_REQUEST_LIMIT;
    const limit =
      configured &&
      /^[1-9]\d*$/.test(configured) &&
      Number.isSafeInteger(Number(configured))
        ? Number(configured)
        : 5;
    const quotaTime = Date.now();
    const day = new Date(quotaTime).toISOString().slice(0, 10);
    phase = "quota";
    const reserved = await db.get<{ requests: number }>(
      sql`INSERT INTO ai_user_daily_usage (day, user_id, requests) SELECT ${day}, ${job.userId}, 1 WHERE COALESCE((SELECT requests FROM ai_daily_usage WHERE day = ${day}), 0) < ${limit} ON CONFLICT(day, user_id) DO UPDATE SET requests = ai_user_daily_usage.requests + 1 WHERE ai_user_daily_usage.requests < 15 RETURNING requests`,
    );
    if (!reserved) {
      const tomorrow = nextUtcDay(quotaTime);
      const deferred = await db
        .update(linkEnrichments)
        .set({
          lease: null,
          leaseUntil: null,
          retryAt: tomorrow,
          lastError: "local_quota",
        })
        .where(owned)
        .returning({ linkId: linkEnrichments.linkId });
      console.info({
        event: "ai_enrichment_deferred",
        message: "The application or user daily AI limit was reached.",
        linkId: job.linkId,
        phase: "quota",
        reason: "local_quota",
        retryAt: new Date(tomorrow * 1000).toISOString(),
        stateUpdated: deferred.length > 0,
        nextAction: deferred.length
          ? "Cron can resume this task after the next UTC day begins."
          : "Task state was not updated because the lease was lost or the task was removed.",
      });
      return null;
    }
    phase = "ai";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
      generateEnrichment(markdown, [], env.AI),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new AiTimeoutError("AI timeout")),
          240000,
        );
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
    const retryable = quota || failure.kind === "temporary";
    const delay = quota
      ? Math.max(1, nextUtcDay() - now())
      : retryDelay(claimed.attempts);
    const code = failure.code
      ? `${failure.reason}:${failure.code}`
      : failure.reason;
    const retryAt = retryable ? now() + delay : null;
    const updated = await db
      .update(linkEnrichments)
      .set({
        lease: null,
        leaseUntil: null,
        status: retryable ? "pending" : "failed",
        attempts: quota ? claimed.attempts : attempts,
        retryAt,
        lastError: code,
      })
      .where(owned)
      .returning({ linkId: linkEnrichments.linkId });
    const description =
      failure.reason === "invalid_json"
        ? "The AI response could not be parsed as JSON."
        : failure.reason === "content_too_large"
          ? "The saved page content exceeds the processing size limit."
          : failure.reason === "invalid_response"
            ? "The AI response did not match the expected structure."
            : failure.reason === "timeout"
              ? "The AI request exceeded the 240-second processing timeout."
              : failure.reason === "provider_quota"
                ? "The AI provider daily quota was reached."
                : failure.reason === "provider_error"
                  ? "The AI provider returned an error."
                  : failure.reason === "configuration_error"
                    ? "The AI binding is missing."
                    : contentMissing
                      ? "The saved page content was not found in storage."
                      : phase === "content"
                        ? "Reading the saved page content failed."
                        : phase === "quota"
                          ? "Reserving an AI attempt in the database failed."
                          : phase === "persistence"
                            ? "Saving the AI result failed."
                            : "AI processing failed for an unclassified reason.";
    const issue = error instanceof ZodError ? error.issues[0] : undefined;
    const field =
      issue &&
      typeof issue.path[0] === "string" &&
      ["response", "summary", "keyPoints", "tags"].includes(issue.path[0])
        ? issue.path[0]
        : undefined;
    console.error({
      event: "ai_enrichment_failed",
      message: description,
      linkId: job.linkId,
      phase,
      category: failure.reason,
      errorType: errorType(error),
      provider: phase === "ai" ? "workers_ai" : undefined,
      model: phase === "ai" ? ENRICHMENT_MODEL : undefined,
      providerCode: failure.code,
      responseChars:
        error instanceof InvalidModelJsonError
          ? error.responseChars
          : undefined,
      responseWasFenced:
        error instanceof InvalidModelJsonError ? error.fenced : undefined,
      validationField: field,
      validationCode: issue?.code,
      incrementsAttemptCount: !quota,
      ...retryDetails(retryable, delay, retryAt, attempts, null),
      nextAction: !updated.length
        ? "Task state was not updated because the lease was lost or the task was removed."
        : quota
          ? "Cron can resume this task after the next UTC day begins."
          : retryable
            ? "Cron recovery can retry after the recorded time."
            : "Automatic retries stopped; inspect the cause before manually retrying.",
      stateUpdated: updated.length > 0,
    });
    // D1 owns scheduled recovery. Redeliver only if saving state threw an error.
    return null;
  }
}
