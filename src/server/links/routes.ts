import { Hono } from "hono";
import type { AppEnv } from "../middlewares/auth";
import { z } from "zod";
import { createLinksService, LinkFetchError } from "./service";
import { InvalidPublicUrlError } from "./public-url";
import { renderBookmarks } from "./bookmarks";
import { getDb } from "../db/db";
import { links, linkScrapes, scrapeCleanup } from "../db/schema";
import { and, eq, sql } from "drizzle-orm";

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
        console.error({ event: "scrape_enqueue_failed" });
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

  routes.delete("/:id", async (c) => {
    const result = positiveInteger.safeParse(c.req.param("id"));
    if (!result.success) return c.json({ error: "Invalid link ID" }, 400);
    const db = getDb(c.env.DB);
    const condition = and(
      eq(links.id, result.data),
      eq(links.userId, c.get("userId")),
    );
    // Persist cleanup and delete atomically, so R2 outages cannot lose the cleanup job.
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
              and(condition, sql`${linkScrapes.scrapeContentKey} IS NOT NULL`),
            ),
        )
        .onConflictDoUpdate({
          target: scrapeCleanup.key,
          set: { notBefore: sql`unixepoch()` },
        }),
      db.delete(links).where(condition).returning({ id: links.id }),
    ]);
    if (!deleted.length) return c.json({ error: "Link not found" }, 404);
    return c.body(null, 204);
  });

  return routes;
}
