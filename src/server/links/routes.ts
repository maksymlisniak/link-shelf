import type { D1Database } from "@cloudflare/workers-types";
import { Hono } from "hono";
import { z } from "zod";
import { createLinksService, LinkFetchError } from "./service";

type Bindings = { DB: D1Database };
type FetchPage = (url: string, init?: RequestInit) => Promise<Response>;

const positiveInteger = z.string().regex(/^[1-9]\d*$/).transform(Number)
  .pipe(z.number().int().max(Number.MAX_SAFE_INTEGER));
const pagination = z.object({
  page: positiveInteger.pipe(z.number().max(1_000_000)).optional().default(1),
  limit: positiveInteger.pipe(z.number().max(100)).optional().default(20),
});
const createLink = z.object({
  url: z.url().refine((value) => {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
  }, "Expected an HTTP or HTTPS URL without credentials"),
});

export function createLinksRoutes(fetchPage?: FetchPage) {
  const routes = new Hono<{ Bindings: Bindings }>();

  routes.get("/", async (c) => {
    const result = pagination.safeParse(c.req.query());
    if (!result.success) return c.json({ error: "Invalid pagination parameters" }, 400);
    return c.json(await createLinksService(c.env.DB, fetchPage).list(result.data.page, result.data.limit));
  });

  routes.post("/", async (c) => {
    let body: unknown;
    try { body = await c.req.json(); } catch { return c.json({ error: "Invalid JSON body" }, 400); }
    const result = createLink.safeParse(body);
    if (!result.success) return c.json({ error: "Invalid link URL" }, 400);
    try {
      const saved = await createLinksService(c.env.DB, fetchPage).save(result.data.url);
      return c.json(saved, 201);
    } catch (error) {
      if (error instanceof LinkFetchError) return c.json({ error: error.message }, 502);
      throw error;
    }
  });

  routes.delete("/:id", async (c) => {
    const result = positiveInteger.safeParse(c.req.param("id"));
    if (!result.success) return c.json({ error: "Invalid link ID" }, 400);
    const deleted = await createLinksService(c.env.DB, fetchPage).delete(result.data);
    if (!deleted) return c.json({ error: "Link not found" }, 404);
    return c.body(null, 204);
  });

  return routes;
}
