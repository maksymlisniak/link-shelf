import { describe, expect, it, mock, spyOn } from "bun:test";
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
import worker from "../index";
import type { MessageBatch } from "@cloudflare/workers-types";
import type { AppEnv } from "../middlewares/auth";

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
  it("acknowledges persisted transient failures and recovers after queue retry limit", async () => {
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
    const job = {
      kind: "enrichment" as const,
      linkId: link.id,
      userId: "alice",
      contentKey: "content",
    };
    let attempts = 0;
    const run = mock(async () => {
      if (++attempts <= 5) throw new Error("transient");
      return { response: { summary: "Recovered", keyPoints: [], tags: [] } };
    });
    const ack = mock(() => {}),
      retry = mock(() => {});
    const env = {
      DB: testDb.database,
      SCRAPE_CONTENT: { get: async () => ({ text: async () => "content" }) },
      AI: { run },
      AI_DAILY_REQUEST_LIMIT: "20",
    } as unknown as AppEnv["Bindings"];
    for (let i = 0; i < 6; i++) {
      await worker.queue(
        {
          queue: "link-shelf-enrich-dev",
          messages: [{ body: job, attempts: 1, ack, retry }],
        } as unknown as MessageBatch<typeof job>,
        env,
      );
      await db
        .update(linkEnrichments)
        .set({ retryAt: 0 })
        .where(eq(linkEnrichments.linkId, link.id));
    }
    expect(ack).toHaveBeenCalledTimes(6);
    expect(retry).not.toHaveBeenCalled();
    expect(await db.select().from(linkEnrichments)).toMatchObject([
      { status: "complete", summary: "Recovered" },
    ]);
  });
  it("keeps recovering a temporary failure after five attempts", async () => {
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
      .values({ linkId: link.id, contentKey: "content", attempts: 4 });
    const run = mock(async () => {
      throw new Error("transient");
    });
    const job = {
      kind: "enrichment" as const,
      linkId: link.id,
      userId: "alice",
      contentKey: "content",
    };
    const env = {
      DB: testDb.database,
      SCRAPE_CONTENT: {
        get: async () => ({ text: async () => "content" }),
      } as unknown as R2Bucket,
      AI: { run },
    };
    expect(await processEnrichment(job, env)).toBeNull();
    const [deferred] = await db.select().from(linkEnrichments);
    expect(deferred.retryAt!).toBeGreaterThanOrEqual(
      Math.floor(Date.now() / 1000) + 21599,
    );
    expect([deferred]).toMatchObject([{ status: "pending", attempts: 5 }]);
    await db
      .update(linkEnrichments)
      .set({ retryAt: 0 })
      .where(eq(linkEnrichments.linkId, link.id));
    await processEnrichment(job, {
      ...env,
      AI: {
        run: async () => ({
          response: { summary: "Recovered", keyPoints: [], tags: [] },
        }),
      },
    });
    expect(await db.select().from(linkEnrichments)).toMatchObject([
      { status: "complete", summary: "Recovered" },
    ]);
  });
  it("defers to the quota day's next midnight when reservation crosses midnight", async () => {
    const database = testDb.database;
    const db = getDb(database);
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
    await database
      .prepare("INSERT INTO ai_daily_usage(day, requests) VALUES (?, 1)")
      .bind("2030-01-01")
      .run();
    let time = Date.UTC(2030, 0, 1, 23, 59, 59);
    const clock = spyOn(Date, "now").mockImplementation(() => time);
    const wrapped = new Proxy(database, {
      get(target, key) {
        if (key !== "prepare") {
          const value = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        }
        return (query: string) => {
          const statement = target.prepare(query);
          if (!query.startsWith("INSERT INTO ai_user_daily_usage"))
            return statement;
          return new Proxy(statement, {
            get(statementTarget, statementKey) {
              if (statementKey !== "bind")
                return Reflect.get(
                  statementTarget,
                  statementKey,
                  statementTarget,
                );
              return (...values: unknown[]) => {
                const bound = statementTarget.bind(...values);
                return new Proxy(bound, {
                  get(boundTarget, boundKey) {
                    if (boundKey === "all")
                      return async () => {
                        const result = await boundTarget.all();
                        time = Date.UTC(2030, 0, 2, 0, 0, 1);
                        return result;
                      };
                    const value = Reflect.get(
                      boundTarget,
                      boundKey,
                      boundTarget,
                    );
                    return typeof value === "function"
                      ? value.bind(boundTarget)
                      : value;
                  },
                });
              };
            },
          });
        };
      },
    });
    try {
      await processEnrichment(
        {
          kind: "enrichment",
          linkId: link.id,
          userId: "alice",
          contentKey: "content",
        },
        {
          DB: wrapped,
          SCRAPE_CONTENT: {
            get: async () => ({ size: 4, text: async () => "test" }),
          } as unknown as R2Bucket,
          AI: { run: async () => ({}) },
          AI_DAILY_REQUEST_LIMIT: "1",
        },
      );
    } finally {
      clock.mockRestore();
    }
    const [job] = await db.select().from(linkEnrichments);
    expect(job.retryAt).toBe(Date.UTC(2030, 0, 2) / 1000);
    expect(job.lastError).toBe("local_quota");
  });
  it("rejects oversized stored content before reading or calling AI", async () => {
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
    const text = mock(async () => "too large");
    const run = mock(async () => ({}));
    await processEnrichment(
      {
        kind: "enrichment",
        linkId: link.id,
        userId: "alice",
        contentKey: "content",
      },
      {
        DB: testDb.database,
        SCRAPE_CONTENT: {
          get: async () => ({ size: 4 * 1024 * 1024 + 1, text }),
        } as unknown as R2Bucket,
        AI: { run },
      },
    );
    expect(text).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(await db.select().from(linkEnrichments)).toMatchObject([
      { status: "failed", lastError: "content_too_large" },
    ]);
  });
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
    expect(sent).toEqual([{ kind: "enrichment", ...job }]);
    await db
      .update(linkEnrichments)
      .set({ recoveryNextAt: 0 })
      .where(eq(linkEnrichments.linkId, link.id));
    await recoverPendingEnrichments(recovery);
    expect(sent).toHaveLength(2);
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
    expect(await processEnrichment(job, env)).toBeNull();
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

describe("per-user AI daily quota", () => {
  it("limits each user to 15 attempts while preserving the shared budget", async () => {
    const db = getDb(testDb.database);
    const [alice, bob] = await db
      .insert(links)
      .values([
        {
          userId: "alice",
          url: "https://example.com/alice",
          title: "A",
          host: "example.com",
        },
        {
          userId: "bob",
          url: "https://example.com/bob",
          title: "B",
          host: "example.com",
        },
      ])
      .returning();
    await db.insert(linkEnrichments).values([
      { linkId: alice.id, contentKey: "alice" },
      { linkId: bob.id, contentKey: "bob" },
    ]);
    const day = new Date().toISOString().slice(0, 10);
    await testDb.database
      .prepare(
        "INSERT INTO ai_user_daily_usage(day,user_id,requests) VALUES (?, ?, 15)",
      )
      .bind(day, "alice")
      .run();
    const run = mock(async () => ({
      response: { summary: "Summary", keyPoints: [], tags: [] },
    }));
    const bucket = {
      get: async () => ({ text: async () => "Page" }),
    } as unknown as R2Bucket;
    const env = {
      DB: testDb.database,
      SCRAPE_CONTENT: bucket,
      AI: { run },
      AI_DAILY_REQUEST_LIMIT: "50",
    };
    await processEnrichment(
      {
        kind: "enrichment",
        linkId: alice.id,
        userId: "alice",
        contentKey: "alice",
      },
      env,
    );
    expect(run).not.toHaveBeenCalled();
    expect(
      await db
        .select()
        .from(linkEnrichments)
        .where(eq(linkEnrichments.linkId, alice.id))
        .get(),
    ).toMatchObject({ status: "pending", lastError: "local_quota" });
    await processEnrichment(
      { kind: "enrichment", linkId: bob.id, userId: "bob", contentKey: "bob" },
      env,
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(
      await testDb.database
        .prepare("SELECT requests FROM ai_daily_usage WHERE day = ?")
        .bind(day)
        .first(),
    ).toMatchObject({ requests: 16 });
  });
});

describe("atomic quota reservation", () => {
  it("does not exceed either limit under concurrent messages", async () => {
    const db = getDb(testDb.database);
    const created = await db
      .insert(links)
      .values(
        Array.from({ length: 20 }, (_, i) => ({
          userId: "alice",
          url: `https://example.com/${i}`,
          title: "A",
          host: "example.com",
        })),
      )
      .returning();
    await db.insert(linkEnrichments).values(
      created.map((link) => ({
        linkId: link.id,
        contentKey: `content-${link.id}`,
      })),
    );
    const run = mock(async () => ({
      response: { summary: "Summary", keyPoints: [], tags: [] },
    }));
    const bucket = {
      get: async () => ({ text: async () => "Page" }),
    } as unknown as R2Bucket;
    await Promise.all(
      created.map((link) =>
        processEnrichment(
          {
            kind: "enrichment",
            linkId: link.id,
            userId: "alice",
            contentKey: `content-${link.id}`,
          },
          {
            DB: testDb.database,
            SCRAPE_CONTENT: bucket,
            AI: { run },
            AI_DAILY_REQUEST_LIMIT: "50",
          },
        ),
      ),
    );
    expect(run).toHaveBeenCalledTimes(15);
    const day = new Date().toISOString().slice(0, 10);
    expect(
      await testDb.database
        .prepare("SELECT requests FROM ai_daily_usage WHERE day = ?")
        .bind(day)
        .first(),
    ).toMatchObject({ requests: 15 });
    expect(
      await testDb.database
        .prepare(
          "SELECT requests FROM ai_user_daily_usage WHERE day = ? AND user_id = ?",
        )
        .bind(day, "alice")
        .first(),
    ).toMatchObject({ requests: 15 });
  });
});

describe("background failure logs", () => {
  it("explains malformed model JSON and its retry without logging response content", async () => {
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
      .values({ linkId: link.id, contentKey: "private-content-key" });
    const output = '{"summary":"private model output';
    const bucket = {
      get: async () => ({ text: async () => "private page content" }),
    } as unknown as R2Bucket;
    const spy = spyOn(console, "error").mockImplementation(() => {});
    try {
      await processEnrichment(
        {
          kind: "enrichment",
          linkId: link.id,
          userId: "alice",
          contentKey: "private-content-key",
        },
        {
          DB: testDb.database,
          SCRAPE_CONTENT: bucket,
          AI: { run: async () => ({ response: output }) },
        },
      );
      const log = spy.mock.calls[0][0] as Record<string, unknown>;
      expect(log).toMatchObject({
        event: "ai_enrichment_failed",
        linkId: link.id,
        phase: "ai",
        category: "invalid_json",
        message: "The AI response could not be parsed as JSON.",
        attempt: 1,
        maxAttempts: null,
        retryable: true,
        responseChars: output.length,
        responseWasFenced: false,
        stateUpdated: true,
      });
      const state = await db
        .select()
        .from(linkEnrichments)
        .where(eq(linkEnrichments.linkId, link.id))
        .get();
      expect(log.retryAt).toBe(new Date(state!.retryAt! * 1000).toISOString());
      expect(JSON.stringify(log)).not.toContain("private");
    } finally {
      spy.mockRestore();
    }
  });
});
