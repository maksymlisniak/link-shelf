import { Hono } from "hono";
import type { AppEnv } from "../middlewares/auth";
import { z } from "zod";
import { createLinksService, LinkFetchError } from "./service";
import { InvalidPublicUrlError } from "./public-url";
import { renderBookmarks } from "./bookmarks";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../db/db";
import { linkScrapes, linkEnrichments, links } from "../db/schema";

type FetchPage = (url: string, init?: RequestInit) => Promise<Response>;
const MAX_BODY_BYTES = 8 * 1024;
const MAX_URL_LENGTH = 2048;

class BodyTooLargeError extends Error {}

async function readJsonBody(request: Request): Promise<unknown> {
  if (!request.body) throw new Error("Missing body");
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) throw new BodyTooLargeError();
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  }
}

const positiveInteger = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(z.number().int().max(Number.MAX_SAFE_INTEGER));
const pagination = z.object({
  page: positiveInteger.pipe(z.number().max(1_000_000)).optional().default(1),
  limit: positiveInteger.pipe(z.number().max(100)).optional().default(20),
  q: z.string().trim().max(200).optional().default(""),
});
const createLink = z.object({
  url: z
    .url()
    .max(MAX_URL_LENGTH)
    .refine((value) => {
      const url = new URL(value);
      return (
        (url.protocol === "http:" || url.protocol === "https:") &&
        !url.username &&
        !url.password
      );
    }, "Expected an HTTP or HTTPS URL without credentials"),
});

export function createLinksRoutes(fetchPage?: FetchPage) {
  const routes = new Hono<AppEnv>();

  routes.get("/export", async (c) => {
    c.header("Cache-Control", "no-store");
    const links = await createLinksService(
      c.env.DB,
      c.get("userId"),
      fetchPage,
    ).exportBookmarks();
    if (links.length > 10000)
      return c.json({ error: "Export supports up to 10,000 links." }, 413);
    c.header(
      "Content-Disposition",
      'attachment; filename="link-shelf-bookmarks.html"',
    );
    return c.body(renderBookmarks(links), 200, {
      "Content-Type": "text/html; charset=UTF-8",
      "X-Content-Type-Options": "nosniff",
    });
  });

  routes.get("/", async (c) => {
    const result = pagination.safeParse(c.req.query());
    if (!result.success)
      return c.json({ error: "Invalid pagination parameters" }, 400);
    return c.json(
      await createLinksService(c.env.DB, c.get("userId"), fetchPage).list(
        result.data.page,
        result.data.limit,
        result.data.q,
      ),
    );
  });

  routes.post("/", async (c) => {
    let allowed: boolean;
    try {
      ({ success: allowed } = await c.env.LINK_SAVE_LIMITER.limit({
        key: c.get("userId"),
      }));
    } catch {
      console.error({
        event: "link_save_failed",
        reason: "rate_limit_unavailable",
      });
      return c.json(
        { error: "Unable to check the save limit. Please try again later." },
        503,
      );
    }
    if (!allowed)
      return c.json(
        { error: "Too many link saves. Please try again later." },
        429,
      );
    let body: unknown;
    try {
      body = await readJsonBody(c.req.raw);
    } catch (error) {
      if (error instanceof BodyTooLargeError)
        return c.json({ error: "Request body must not exceed 8 KB" }, 413);
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    const result = createLink.safeParse(body);
    if (!result.success)
      return c.json(
        { error: "Invalid link URL (maximum 2048 characters)" },
        400,
      );
    try {
      const userId = c.get("userId");
      const service = createLinksService(c.env.DB, userId, fetchPage);
      const key = `scrapes/${crypto.randomUUID()}.md`;
      const saved = await service.save(result.data.url, key);
      try {
        await c.env.SCRAPE_QUEUE.send({ linkId: saved.id, userId, key });
      } catch {
        console.error({
          event: "scrape_enqueue_failed",
          message: "Could not enqueue a scrape task.",
          linkId: saved.id,
          nextAction: "The task remains in D1; cron can retry delivery.",
        });
        return c.json(saved, 201);
      }
      return c.json(saved, 201);
    } catch (error) {
      if (error instanceof InvalidPublicUrlError) {
        console.warn({
          event: "link_save_rejected",
          reason: "invalid_public_url",
        });
        return c.json({ error: error.message }, 400);
      }
      if (error instanceof LinkFetchError) {
        console.warn({ event: "link_save_failed", reason: error.reason });
        return c.json({ error: error.message }, 502);
      }
      throw error;
    }
  });

  // Reset only failed work belonging to the caller. Cron recovers it if enqueue fails.
  routes.post("/:id/retry/:stage", async (c) => {
    const parsed = positiveInteger.safeParse(c.req.param("id"));
    const stage = c.req.param("stage");
    if (!parsed.success || (stage !== "scrape" && stage !== "enrichment"))
      return c.json({ error: "Invalid retry request" }, 400);
    const db = getDb(c.env.DB);
    const userId = c.get("userId");
    if (stage === "scrape") {
      const [job] = await db
        .update(linkScrapes)
        .set({
          scrapeStatus: "pending",
          scrapeAttempts: 0,
          scrapeRetryAt: null,
          scrapeLease: null,
          scrapeLeaseUntil: null,
          scrapeError: null,
        })
        .where(
          and(
            eq(linkScrapes.linkId, parsed.data),
            eq(linkScrapes.scrapeStatus, "failed"),
            sql`${linkScrapes.scrapeKey} IS NOT NULL`,
            sql`exists (select 1 from ${links} where ${links.id} = ${linkScrapes.linkId} and ${links.userId} = ${userId})`,
          ),
        )
        .returning({ key: linkScrapes.scrapeKey });
      if (!job?.key) return c.json({ error: "Failed task not found" }, 404);
      try {
        await c.env.SCRAPE_QUEUE.send({
          linkId: parsed.data,
          userId,
          key: job.key,
        });
      } catch {
        console.error({
          event: "scrape_enqueue_failed",
          message: "Could not enqueue a manually retried scrape task.",
          linkId: parsed.data,
          nextAction: "The task remains in D1; cron can retry delivery.",
        });
      }
    } else {
      const [job] = await db
        .update(linkEnrichments)
        .set({
          status: "pending",
          attempts: 0,
          retryAt: null,
          lease: null,
          leaseUntil: null,
          lastError: null,
        })
        .where(
          and(
            eq(linkEnrichments.linkId, parsed.data),
            eq(linkEnrichments.status, "failed"),
            sql`exists (select 1 from ${links} where ${links.id} = ${linkEnrichments.linkId} and ${links.userId} = ${userId})`,
          ),
        )
        .returning({ contentKey: linkEnrichments.contentKey });
      if (!job) return c.json({ error: "Failed task not found" }, 404);
      try {
        await c.env.ENRICH_QUEUE.send({
          kind: "enrichment",
          linkId: parsed.data,
          userId,
          contentKey: job.contentKey,
        });
      } catch {
        console.error({
          event: "ai_enrichment_enqueue_failed",
          message: "Could not enqueue a manually retried AI task.",
          linkId: parsed.data,
          nextAction: "The task remains in D1; cron can retry delivery.",
        });
      }
    }
    return c.json({ status: "pending" }, 202);
  });

  routes.delete("/:id", async (c) => {
    const result = positiveInteger.safeParse(c.req.param("id"));
    if (!result.success) return c.json({ error: "Invalid link ID" }, 400);
    const deleted = await createLinksService(
      c.env.DB,
      c.get("userId"),
      fetchPage,
    ).delete(result.data);
    if (!deleted) return c.json({ error: "Link not found" }, 404);
    return c.body(null, 204);
  });

  return routes;
}
