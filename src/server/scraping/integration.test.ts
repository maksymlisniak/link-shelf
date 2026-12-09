import { describe, expect, it } from "bun:test";
import { migrate } from "drizzle-orm/d1/migrator";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { getDb } from "../db/db";
import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import { Hono } from "hono";
import { createLinksRoutes } from "../links/routes";
import type { AppEnv } from "../middlewares/auth";
import { cleanupScrapeObjects, recoverPendingScrapes } from "./service";
import { processEnrichment } from "../enrichment/service";
import { recoverPendingEnrichments } from "../enrichment/dispatch";

describe("scraping integration", () => {
  it("recovers repeated AI failures through a local queue and cron", async () => {
    const build = await Bun.build({
      entrypoints: [`${import.meta.dir}/../../../test/enrichment-worker.ts`],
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
        queueProducers: { ENRICH_QUEUE: "link-shelf-enrich-dev" },
        queueConsumers: {
          "link-shelf-enrich-dev": {
            maxBatchSize: 1,
            maxBatchTimeout: 1,
            maxRetries: 3,
          },
        },
        bindings: { AI_FAIL_FIRST_FIVE: "1", AI_DAILY_REQUEST_LIMIT: "20" },
      }),
    );
    try {
      const database = (await mf.getD1Database("DB")) as unknown as D1Database;
      await migrate(getDb(database), {
        migrationsFolder: `${import.meta.dir}/../db/migrations`,
      });
      const bucket = await mf.getR2Bucket("SCRAPE_CONTENT");
      await bucket.put("content", "Page content");
      await database
        .prepare(
          "INSERT INTO links(id,user_id,url,title,host) VALUES (1,'u','https://example.com','Example','example.com')",
        )
        .run();
      await database
        .prepare(
          "INSERT INTO link_scrapes(link_id,scrape_status,scrape_content_key) VALUES (1,'complete','content')",
        )
        .run();
      await database
        .prepare(
          "INSERT INTO link_enrichments(link_id,content_key) VALUES (1,'content')",
        )
        .run();
      const queue = await mf.getQueueProducer("ENRICH_QUEUE");
      const env = {
        DB: database,
        ENRICH_QUEUE: queue as unknown as AppEnv["Bindings"]["ENRICH_QUEUE"],
      };
      for (let attempt = 1; attempt <= 6; attempt++) {
        await recoverPendingEnrichments(env);
        let state: {
          status: string;
          attempts: number;
          retry_at: number | null;
        } | null = null;
        for (let i = 0; i < 80; i++) {
          await Bun.sleep(100);
          state = await database
            .prepare(
              "SELECT status,attempts,retry_at FROM link_enrichments WHERE link_id = 1",
            )
            .first();
          if (
            state &&
            (state.attempts >= attempt || state.status === "complete")
          )
            break;
        }
        if (attempt <= 5) {
          expect(state).toMatchObject({ status: "pending", attempts: attempt });
          expect(state?.retry_at).toBeTruthy();
          await database
            .prepare(
              "UPDATE link_enrichments SET retry_at = 0 WHERE link_id = 1",
            )
            .run();
        } else expect(state?.status).toBe("complete");
      }
    } finally {
      await mf.dispose();
    }
  }, 60000);
  it("retries through the local queue, saves content, and cleans it up", async () => {
    let firecrawlCalls = 0;
    const build = await Bun.build({
      entrypoints: [`${import.meta.dir}/../../../test/enrichment-worker.ts`],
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
        queueProducers: {
          SCRAPE_QUEUE: "test-scrape",
          ENRICH_QUEUE: "test-enrich",
        },
        queueConsumers: {
          "test-scrape": { maxBatchSize: 1, maxBatchTimeout: 1 },
          "test-enrich": { maxBatchSize: 1, maxBatchTimeout: 1 },
        },
        bindings: { FIRECRAWL_API_KEY: "test" },
        outboundService: async (request) => {
          if (new URL(request.url).hostname !== "api.firecrawl.dev")
            return new Response("<title>Initial metadata</title>", {
              headers: { "content-type": "text/html" },
            });
          return ++firecrawlCalls === 1
            ? new Response(null, { status: 503 })
            : Response.json({
                success: true,
                data: {
                  markdown: "# Integration content",
                  metadata: { title: "Enriched title", statusCode: 200 },
                },
              });
        },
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
        .route("/api/links", createLinksRoutes());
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
      const created = (await response.json()) as {
        id: number;
        title: string;
        scrapeStatus: string;
      };
      expect(created).toMatchObject({
        title: "example.com",
        scrapeStatus: "pending",
      });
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
      expect(
        await database
          .prepare("SELECT title FROM links WHERE id = ?")
          .bind(created.id)
          .first(),
      ).toEqual({ title: "Initial metadata" });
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
      const ai = {
        run: async (model: string, input: unknown) => {
          const token = process.env.TEST_WORKERS_AI_TOKEN;
          if (!token)
            return {
              response: {
                summary: "Integration summary",
                keyPoints: ["Integration point"],
                tags: ["Integration"],
              },
            };
          const account = process.env.TEST_WORKERS_AI_ACCOUNT;
          if (!account)
            throw new Error(
              "TEST_WORKERS_AI_ACCOUNT is required for a live AI test",
            );
          const response = await fetch(
            `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${model}`,
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify(input),
            },
          );
          if (!response.ok)
            throw new Error(`Workers AI returned ${response.status}`);
          const data = (await response.json()) as { result: unknown };
          return data.result;
        },
      };
      let completed = false;
      for (let i = 0; i < 80; i++) {
        const state = await database
          .prepare("SELECT status FROM link_enrichments WHERE link_id = ?")
          .bind(created.id)
          .first<{ status: string }>();
        if (state?.status === "complete") {
          completed = true;
          break;
        }
        await Bun.sleep(100);
      }
      expect(completed).toBe(true);
      // A duplicate queue delivery is harmless and does not invoke AI again.
      await processEnrichment(
        {
          kind: "enrichment",
          linkId: created.id,
          userId: "integration-user",
          contentKey: record!.scrape_content_key,
        },
        { ...env, AI: ai },
      );
      const listing = await app.request("/api/links", {}, env);
      const data = (await listing.json()) as {
        items: {
          aiSummary: string | null;
          tags: string[];
          enrichmentStatus: string;
        }[];
      };
      expect(data.items[0].enrichmentStatus).toBe("complete");
      expect(data.items[0].aiSummary).toBeTruthy();
      expect(data.items[0].tags.length).toBeGreaterThan(0);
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
  }, 60000);
});
