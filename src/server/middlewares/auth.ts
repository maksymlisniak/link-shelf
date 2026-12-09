import { clerkMiddleware, getAuth } from "@clerk/hono";
import type { D1Database } from "@cloudflare/workers-types";
import { createMiddleware } from "hono/factory";
import type { ScrapeJob } from "../scraping/service";
import type { EnrichmentJob } from "../enrichment/service";
import type { R2Bucket } from "@cloudflare/workers-types";

export type AppEnv = {
  Bindings: {
    DB: D1Database;
    SCRAPE_QUEUE: { send(job: ScrapeJob): Promise<void> };
    ENRICH_QUEUE: { send(job: EnrichmentJob): Promise<void> };
    SCRAPE_CONTENT: R2Bucket;
    AI?: { run(model: string, input: unknown): Promise<unknown> };
    AI_DAILY_REQUEST_LIMIT?: string;
    ADMIN_PASSWORD?: string;
    ADMIN_LOGIN_LIMITER: {
      limit(options: { key: string }): Promise<{ success: boolean }>;
    };
    FIRECRAWL_API_KEY: string;
    FIRECRAWL_MAX_CONCURRENCY?: string;
    FIRECRAWL_REQUESTS_PER_MINUTE?: string;
    LINK_SAVE_LIMITER: {
      limit(options: { key: string }): Promise<{ success: boolean }>;
    };
    CLERK_SECRET_KEY?: string;
    CLERK_PUBLISHABLE_KEY?: string;
    CLERK_JWT_KEY?: string;
  };
  Variables: { userId: string };
};

export const checkAuthConfig = createMiddleware<AppEnv>(async (c, next) => {
  if (!c.req.header("Authorization")?.startsWith("Bearer "))
    return c.json({ error: "Unauthorized" }, 401);
  if (!c.env.CLERK_SECRET_KEY || !c.env.CLERK_PUBLISHABLE_KEY)
    return c.json({ error: "Authentication is not configured" }, 503);
  await next();
});

export const authenticateWithClerk = createMiddleware<AppEnv>((c, next) =>
  clerkMiddleware({
    secretKey: c.env.CLERK_SECRET_KEY,
    publishableKey: c.env.CLERK_PUBLISHABLE_KEY,
    jwtKey: c.env.CLERK_JWT_KEY,
  })(c, next),
);

export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const userId = getAuth(c)?.userId;
  if (!userId) return c.json({ error: "Unauthorized" }, 401);
  c.set("userId", userId);
  await next();
});
