import { describe, expect, it } from "bun:test";
import { migrate } from "drizzle-orm/d1/migrator";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { getDb } from "../db/db";
import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import { Hono } from "hono";
import { createLinksRoutes } from "../links/routes";
import type { AppEnv } from "../middlewares/auth";
import { cleanupScrapeObjects, recoverPendingScrapes } from "./service";

describe("scraping integration", () => {
  it("retries through the local queue, saves content, and cleans it up", async () => {
    let firecrawlCalls = 0;
    const build = await Bun.build({
      entrypoints: [`${import.meta.dir}/../index.ts`],
      target: "browser",
    });
    if (!build.success) throw new Error("Could not build test worker");
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: await build.outputs[0].text(),
        compatibilityDate: "2026-12-05",
        d1Databases: ["DB"],
        r2Buckets: ["SCRAPE_CONTENT"],
        queueProducers: { SCRAPE_QUEUE: "test-scrape" },
        queueConsumers: {
          "test-scrape": { maxBatchSize: 1, maxBatchTimeout: 1 },
        },
        bindings: { FIRECRAWL_API_KEY: "test" },
        outboundService: async () =>
          ++firecrawlCalls === 1
            ? new Response(null, { status: 503 })
            : Response.json({
                success: true,
                data: {
                  markdown: "# Integration content",
                  metadata: { title: "Enriched title", statusCode: 200 },
                },
              }),
      }),
    );
    try {
      const database = (await mf.getD1Database("DB")) as unknown as D1Database;
      await migrate(getDb(database), {
        migrationsFolder: `${import.meta.dir}/../db/migrations`,
      });
      const bucket = await mf.getR2Bucket("SCRAPE_CONTENT");
      const queue = await mf.getQueueProducer("SCRAPE_QUEUE");
      const app = new Hono<AppEnv>()
        .use("*", async (c, next) => {
          c.set("userId", "integration-user");
          await next();
        })
        .route(
          "/api/links",
          createLinksRoutes(
            async () =>
              new Response("<title>Initial</title>", {
                headers: { "content-type": "text/html" },
              }),
          ),
        );
      const env = {
        DB: database,
        SCRAPE_CONTENT: bucket as unknown as R2Bucket,
        SCRAPE_QUEUE: queue as unknown as AppEnv["Bindings"]["SCRAPE_QUEUE"],
        LINK_SAVE_LIMITER: { limit: async () => ({ success: true }) },
        FIRECRAWL_API_KEY: "test",
      };
      const response = await app.request(
        "/api/links",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url: "https://example.com" }),
        },
        env,
      );
      expect(response.status).toBe(201);
      const created = (await response.json()) as { id: number };
      let scheduled: { scrape_retry_at: number | null } | null = null;
      for (let i = 0; i < 80; i++) {
        await Bun.sleep(100);
        scheduled = await database
          .prepare("SELECT scrape_retry_at FROM link_scrapes WHERE link_id = ?")
          .bind(created.id)
          .first();
        if (scheduled?.scrape_retry_at) break;
      }
      expect(scheduled?.scrape_retry_at).toBeTruthy();
      await database
        .prepare(
          "UPDATE link_scrapes SET scrape_retry_at = 0 WHERE link_id = ?",
        )
        .bind(created.id)
        .run();
      await recoverPendingScrapes(env);
      let record: {
        scrape_status: string;
        scrape_content_key: string;
        title: string;
      } | null = null;
      for (let i = 0; i < 80; i++) {
        await Bun.sleep(100);
        record = await database
          .prepare(
            "SELECT s.scrape_status, s.scrape_content_key, l.title FROM link_scrapes s JOIN links l ON l.id = s.link_id WHERE l.id = ?",
          )
          .bind(created.id)
          .first();
        if (record?.scrape_status === "complete") break;
      }
      expect(record?.scrape_status).toBe("complete");
      expect(record?.title).toBe("Enriched title");
      expect(firecrawlCalls).toBe(2);
      expect(await (await bucket.get(record!.scrape_content_key))?.text()).toBe(
        "# Integration content",
      );
      const deleted = await app.request(
        `/api/links/${created.id}`,
        { method: "DELETE" },
        env,
      );
      expect(deleted.status).toBe(204);
      expect(
        await database
          .prepare("SELECT key FROM scrape_cleanup WHERE key = ?")
          .bind(record!.scrape_content_key)
          .first(),
      ).toBeTruthy();
      await database
        .prepare("UPDATE scrape_cleanup SET not_before = 0 WHERE key = ?")
        .bind(record!.scrape_content_key)
        .run();
      await cleanupScrapeObjects(env);
      expect(await bucket.get(record!.scrape_content_key)).toBeNull();
    } finally {
      await mf.dispose();
    }
  }, 20000);
});
