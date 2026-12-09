import { describe, expect, it, mock } from "bun:test";
import type { R2Bucket } from "@cloudflare/workers-types";
import { eq } from "drizzle-orm";
import { useTestDatabase } from "../../../test/database";
import { getDb } from "../db/db";
import {
  linkEnrichments,
  links,
  linkScrapes,
  linkTags,
  tags,
} from "../db/schema";
import { processEnrichment, type EnrichmentJob } from "./service";
import { dispatchEnrichment, recoverPendingEnrichments } from "./dispatch";

async function processPendingEnrichments(
  env: Parameters<typeof processEnrichment>[1],
) {
  const jobs: EnrichmentJob[] = [];
  await recoverPendingEnrichments({
    DB: env.DB,
    ENRICH_QUEUE: {
      send: async (job) => {
        jobs.push(job);
      },
    },
  });
  for (const job of jobs) await processEnrichment(job, env);
}

const testDb = useTestDatabase();
describe("background enrichment", () => {
  it("recovers after enqueue failure and respects retry and lease times", async () => {
    const db = getDb(testDb.database);
    const [link] = await db
      .insert(links)
      .values({
        userId: "alice",
        url: "https://example.com",
        title: "Example",
        host: "example.com",
      })
      .returning();
    await db.insert(linkScrapes).values({
      linkId: link.id,
      scrapeStatus: "complete",
      scrapeContentKey: "content",
    });
    const job = { linkId: link.id, userId: "alice", contentKey: "content" };
    await dispatchEnrichment(
      {
        DB: testDb.database,
        ENRICH_QUEUE: {
          send: async () => {
            throw new Error("offline");
          },
        },
      },
      job,
    );
    expect(await db.select().from(linkEnrichments)).toMatchObject([
      { status: "pending", contentKey: "content" },
    ]);
    const sent: EnrichmentJob[] = [];
    const recovery = {
      DB: testDb.database,
      ENRICH_QUEUE: {
        send: async (item: EnrichmentJob) => {
          sent.push(item);
        },
      },
    };
    const future = Math.floor(Date.now() / 1000) + 3600;
    await db
      .update(linkEnrichments)
      .set({ leaseUntil: future })
      .where(eq(linkEnrichments.linkId, link.id));
    await recoverPendingEnrichments(recovery);
    expect(sent).toHaveLength(0);
    await db
      .update(linkEnrichments)
      .set({ leaseUntil: 0, retryAt: future })
      .where(eq(linkEnrichments.linkId, link.id));
    await recoverPendingEnrichments(recovery);
    expect(sent).toHaveLength(0);
    await db
      .update(linkEnrichments)
      .set({ retryAt: 0 })
      .where(eq(linkEnrichments.linkId, link.id));
    await recoverPendingEnrichments(recovery);
    await recoverPendingEnrichments(recovery);
    expect(sent).toEqual([
      { kind: "enrichment", ...job },
      { kind: "enrichment", ...job },
    ]);
    expect(await db.select().from(linkEnrichments)).toHaveLength(1);
  });

  it("does not dispatch content from a scrape that lost ownership", async () => {
    const db = getDb(testDb.database);
    const [link] = await db
      .insert(links)
      .values({
        userId: "alice",
        url: "https://example.com",
        title: "Example",
        host: "example.com",
      })
      .returning();
    await db.insert(linkScrapes).values({
      linkId: link.id,
      scrapeStatus: "complete",
      scrapeContentKey: "winning-content",
    });
    const send = mock(async () => {});
    await dispatchEnrichment(
      { DB: testDb.database, ENRICH_QUEUE: { send } },
      { linkId: link.id, userId: "alice", contentKey: "stale-content" },
    );
    expect(send).not.toHaveBeenCalled();
    expect(await db.select().from(linkEnrichments)).toHaveLength(0);
  });

  it("does not persist results after losing an enrichment lease", async () => {
    const db = getDb(testDb.database);
    const [link] = await db
      .insert(links)
      .values({
        userId: "alice",
        url: "https://example.com",
        title: "Example",
        host: "example.com",
      })
      .returning();
    await db
      .insert(linkEnrichments)
      .values({ linkId: link.id, contentKey: "content" });
    const bucket = {
      get: async () => ({ text: async () => "Page content" }),
    } as unknown as R2Bucket;
    await processEnrichment(
      {
        kind: "enrichment",
        linkId: link.id,
        userId: "alice",
        contentKey: "content",
      },
      {
        DB: testDb.database,
        SCRAPE_CONTENT: bucket,
        AI: {
          run: async () => {
            await db
              .update(linkEnrichments)
              .set({ lease: "new-owner" })
              .where(eq(linkEnrichments.linkId, link.id));
            return {
              response: { summary: "Stale", keyPoints: [], tags: ["Stale"] },
            };
          },
        },
      },
    );
    expect(await db.select().from(linkEnrichments)).toMatchObject([
      { status: "pending", lease: "new-owner", summary: null },
    ]);
    expect(await db.select().from(tags)).toHaveLength(0);
  });

  it("stores results and reuses tags within the owner account", async () => {
    const db = getDb(testDb.database);
    const [link] = await db
      .insert(links)
      .values({
        userId: "alice",
        url: "https://example.com",
        title: "Example",
        host: "example.com",
      })
      .returning();
    await db.insert(linkScrapes).values({
      linkId: link.id,
      scrapeStatus: "complete",
      scrapeContentKey: "content",
    });
    await db.insert(tags).values([
      { userId: "alice", name: "Web", normalized: "web" },
      { userId: "bob", name: "Private", normalized: "private" },
    ]);
    const run = mock(async () => ({
      response: {
        summary: "Summary",
        keyPoints: ["Point"],
        tags: ["web", "New"],
      },
    }));
    const bucket = {
      get: async () => ({ text: async () => "Page content" }),
    } as unknown as R2Bucket;
    await processPendingEnrichments({
      DB: testDb.database,
      SCRAPE_CONTENT: bucket,
      AI: { run },
    });
    const saved = await db
      .select()
      .from(linkEnrichments)
      .where(eq(linkEnrichments.linkId, link.id))
      .get();
    expect(saved).toMatchObject({
      status: "complete",
      summary: "Summary",
      keyPoints: ["Point"],
      readingMinutes: 1,
      promptVersion: "2",
    });
    expect(await db.select().from(linkTags)).toHaveLength(2);
    expect(
      await db.select().from(tags).where(eq(tags.userId, "alice")),
    ).toHaveLength(2);
    expect(JSON.stringify(run.mock.calls)).not.toContain("Private");
  });
  it("does not alter the saved link when AI fails", async () => {
    const db = getDb(testDb.database);
    const [link] = await db
      .insert(links)
      .values({
        userId: "alice",
        url: "https://example.com",
        title: "Example",
        host: "example.com",
      })
      .returning();
    await db.insert(linkScrapes).values({
      linkId: link.id,
      scrapeStatus: "complete",
      scrapeContentKey: "content",
    });
    const bucket = {
      get: async () => ({ text: async () => "Page content" }),
    } as unknown as R2Bucket;
    await processPendingEnrichments({
      DB: testDb.database,
      SCRAPE_CONTENT: bucket,
      AI: {
        run: async () => {
          throw new Error("unavailable");
        },
      },
    });
    expect(
      await db.select().from(links).where(eq(links.id, link.id)).get(),
    ).toMatchObject({ title: "Example" });
    expect(
      await db
        .select()
        .from(linkEnrichments)
        .where(eq(linkEnrichments.linkId, link.id))
        .get(),
    ).toMatchObject({ status: "pending", attempts: 1 });
  });
  it("does not create tags if the link is deleted during generation", async () => {
    const db = getDb(testDb.database);
    const [link] = await db
      .insert(links)
      .values({
        userId: "alice",
        url: "https://example.com",
        title: "Example",
        host: "example.com",
      })
      .returning();
    await db.insert(linkScrapes).values({
      linkId: link.id,
      scrapeStatus: "complete",
      scrapeContentKey: "content",
    });
    const bucket = {
      get: async () => ({ text: async () => "Page content" }),
    } as unknown as R2Bucket;
    await processPendingEnrichments({
      DB: testDb.database,
      SCRAPE_CONTENT: bucket,
      AI: {
        run: async () => {
          await db.delete(links).where(eq(links.id, link.id));
          return {
            response: { summary: "Summary", keyPoints: [], tags: ["New"] },
          };
        },
      },
    });
    expect(await db.select().from(tags)).toHaveLength(0);
    expect(await db.select().from(linkTags)).toHaveLength(0);
  });
  it("leaves additional links pending after the daily request limit", async () => {
    const db = getDb(testDb.database);
    for (let i = 0; i < 6; i++) {
      const [link] = await db
        .insert(links)
        .values({
          userId: "alice",
          url: `https://example.com/${i}`,
          title: "Example",
          host: "example.com",
        })
        .returning();
      await db.insert(linkScrapes).values({
        linkId: link.id,
        scrapeStatus: "complete",
        scrapeContentKey: `content-${i}`,
      });
    }
    const run = mock(async () => ({
      response: { summary: "Summary", keyPoints: [], tags: [] },
    }));
    const bucket = {
      get: async () => ({ text: async () => "Page content" }),
    } as unknown as R2Bucket;
    const env = { DB: testDb.database, SCRAPE_CONTENT: bucket, AI: { run } };
    await processPendingEnrichments(env);
    await processPendingEnrichments(env);
    expect(run).toHaveBeenCalledTimes(5);
    expect(
      await db
        .select()
        .from(linkEnrichments)
        .where(eq(linkEnrichments.status, "pending")),
    ).toHaveLength(1);
  });
  it("honors the configured daily limit", async () => {
    const db = getDb(testDb.database);
    for (let i = 0; i < 3; i++) {
      const [link] = await db
        .insert(links)
        .values({
          userId: "alice",
          url: `https://example.com/${i}`,
          title: "Example",
          host: "example.com",
        })
        .returning();
      await db.insert(linkScrapes).values({
        linkId: link.id,
        scrapeStatus: "complete",
        scrapeContentKey: `content-${i}`,
      });
    }
    const run = mock(async () => ({
      response: { summary: "Summary", keyPoints: [], tags: [] },
    }));
    const bucket = {
      get: async () => ({ text: async () => "Page content" }),
    } as unknown as R2Bucket;
    await processPendingEnrichments({
      DB: testDb.database,
      SCRAPE_CONTENT: bucket,
      AI: { run },
      AI_DAILY_REQUEST_LIMIT: "2",
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(
      await db
        .select()
        .from(linkEnrichments)
        .where(eq(linkEnrichments.status, "pending")),
    ).toHaveLength(1);
  });
  it("retries a temporary AI failure and completes without duplicating tags", async () => {
    const db = getDb(testDb.database);
    const [link] = await db
      .insert(links)
      .values({
        userId: "alice",
        url: "https://example.com",
        title: "Example",
        host: "example.com",
      })
      .returning();
    await db
      .insert(linkEnrichments)
      .values({ linkId: link.id, contentKey: "content" });
    const bucket = {
      get: async () => ({ text: async () => "Page content" }),
    } as unknown as R2Bucket;
    let attempts = 0;
    const run = mock(async () => {
      if (++attempts === 1) throw new Error("transient");
      return { response: { summary: "Summary", keyPoints: [], tags: ["Web"] } };
    });
    const job = {
      kind: "enrichment" as const,
      linkId: link.id,
      userId: "alice",
      contentKey: "content",
    };
    const env = { DB: testDb.database, SCRAPE_CONTENT: bucket, AI: { run } };
    expect(await processEnrichment(job, env)).toBeWithin(60, 120);
    await db
      .update(linkEnrichments)
      .set({ retryAt: 0 })
      .where(eq(linkEnrichments.linkId, link.id));
    expect(await processEnrichment(job, env)).toBeNull();
    expect(await processEnrichment(job, env)).toBeNull();
    expect(run).toHaveBeenCalledTimes(2);
    expect(await db.select().from(linkTags)).toHaveLength(1);
    expect(
      await db
        .select()
        .from(linkEnrichments)
        .where(eq(linkEnrichments.linkId, link.id))
        .get(),
    ).toMatchObject({ status: "complete" });
  });
  it("does not leave partial tags if the result transaction fails", async () => {
    const db = getDb(testDb.database);
    const [link] = await db
      .insert(links)
      .values({
        userId: "alice",
        url: "https://example.com",
        title: "Example",
        host: "example.com",
      })
      .returning();
    await db
      .insert(linkEnrichments)
      .values({ linkId: link.id, contentKey: "content" });
    const bucket = {
      get: async () => ({ text: async () => "Page content" }),
    } as unknown as R2Bucket;
    const broken = new Proxy(testDb.database, {
      get(target, prop) {
        if (prop === "batch")
          return async () => {
            throw new Error("D1 unavailable");
          };
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const job = {
      kind: "enrichment" as const,
      linkId: link.id,
      userId: "alice",
      contentKey: "content",
    };
    await processEnrichment(job, {
      DB: broken,
      SCRAPE_CONTENT: bucket,
      AI: {
        run: async () => ({
          response: { summary: "Summary", keyPoints: [], tags: ["Web"] },
        }),
      },
    });
    expect(await db.select().from(tags)).toHaveLength(0);
    expect(await db.select().from(linkTags)).toHaveLength(0);
    expect(
      await db
        .select()
        .from(linkEnrichments)
        .where(eq(linkEnrichments.linkId, link.id))
        .get(),
    ).toMatchObject({ status: "pending", attempts: 1 });
  });
  it("recovers an unsent job and ignores concurrent deliveries", async () => {
    const db = getDb(testDb.database);
    const [link] = await db
      .insert(links)
      .values({
        userId: "alice",
        url: "https://example.com",
        title: "Example",
        host: "example.com",
      })
      .returning();
    await db.insert(linkScrapes).values({
      linkId: link.id,
      scrapeStatus: "complete",
      scrapeContentKey: "content",
    });
    const jobs: EnrichmentJob[] = [];
    await recoverPendingEnrichments({
      DB: testDb.database,
      ENRICH_QUEUE: {
        send: async (job) => {
          jobs.push(job);
        },
      },
    });
    expect(jobs).toHaveLength(1);
    const bucket = {
      get: async () => ({ text: async () => "Page content" }),
    } as unknown as R2Bucket;
    let release!: () => void;
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = mock(async () => {
      started();
      await waiting;
      return { response: { summary: "Summary", keyPoints: [], tags: [] } };
    });
    const env = { DB: testDb.database, SCRAPE_CONTENT: bucket, AI: { run } };
    const first = processEnrichment(jobs[0], env);
    await entered;
    await processEnrichment(jobs[0], env);
    release();
    await first;
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("provider error recovery", () => {
  it("defers provider daily quota without spending an attempt and stops on a permanent model error", async () => {
    const db = getDb(testDb.database);
    const [link] = await db
      .insert(links)
      .values({
        userId: "alice",
        url: "https://example.com/quota",
        title: "Example",
        host: "example.com",
      })
      .returning();
    await db
      .insert(linkEnrichments)
      .values({ linkId: link.id, contentKey: "content" });
    const job = {
      kind: "enrichment" as const,
      linkId: link.id,
      userId: "alice",
      contentKey: "content",
    };
    const bucket = {
      get: async () => ({ text: async () => "Page" }),
    } as unknown as R2Bucket;
    const env = {
      DB: testDb.database,
      SCRAPE_CONTENT: bucket,
      AI: {
        run: async (): Promise<never> => {
          throw new Error("3036: quota");
        },
      },
    };
    expect(await processEnrichment(job, env)).toBeNull();
    let state = await db
      .select()
      .from(linkEnrichments)
      .where(eq(linkEnrichments.linkId, link.id))
      .get();
    expect(state).toMatchObject({
      status: "pending",
      attempts: 0,
      lastError: "provider_quota:3036",
    });
    expect(state!.retryAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
    await db
      .update(linkEnrichments)
      .set({ retryAt: 0 })
      .where(eq(linkEnrichments.linkId, link.id));
    env.AI.run = async () => {
      throw new Error("3042: invalid model");
    };
    expect(await processEnrichment(job, env)).toBeNull();
    state = await db
      .select()
      .from(linkEnrichments)
      .where(eq(linkEnrichments.linkId, link.id))
      .get();
    expect(state).toMatchObject({
      status: "failed",
      attempts: 1,
      lastError: "provider_error:3042",
      retryAt: null,
    });
  });
});
