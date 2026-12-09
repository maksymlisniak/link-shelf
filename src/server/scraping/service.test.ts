import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import type { R2Bucket } from "@cloudflare/workers-types";
import { eq } from "drizzle-orm";
import { useTestDatabase } from "../../../test/database";
import { getDb } from "../db/db";
import { links, linkScrapes, scrapeCleanup } from "../db/schema";
import {
  cleanupScrapeObjects,
  processScrape as processScrapeImplementation,
  recoverPendingScrapes,
} from "./service";
import worker from "../index";
import type { MessageBatch } from "@cloudflare/workers-types";
import type { AppEnv } from "../middlewares/auth";
import type { ScrapeJob } from "./service";

const testDb = useTestDatabase();
async function createLink(
  input: typeof links.$inferInsert & Partial<typeof linkScrapes.$inferInsert>,
) {
  const {
    scrapeStatus,
    scrapeKey,
    scrapeLease,
    scrapeLeaseUntil,
    scrapeContentKey,
    ...value
  } = input;
  const db = getDb(testDb.database);
  const [link] = await db.insert(links).values(value).returning();
  await db.insert(linkScrapes).values({
    linkId: link.id,
    scrapeStatus,
    scrapeKey,
    scrapeLease,
    scrapeLeaseUntil,
    scrapeContentKey,
  });
  return link;
}
const metadataFetch = Object.assign(
  async () => new Response(null, { status: 200 }),
  { preconnect: globalThis.fetch.preconnect },
);
const processScrape = (
  job: Parameters<typeof processScrapeImplementation>[0],
  env: Parameters<typeof processScrapeImplementation>[1],
) => processScrapeImplementation(job, { ...env, metadataFetch });
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("scrape processing", () => {
  for (const change of ["delete", "replace lease"] as const) {
    it(`does not start Firecrawl when ${change} occurs during metadata fetch`, async () => {
      const db = getDb(testDb.database);
      const link = await createLink({
        userId: "user_a",
        url: "https://example.com",
        title: "Example",
        host: "example.com",
        scrapeStatus: "pending",
        scrapeKey: "scrapes/test.md",
      });
      const provider = mock(async () => new Response(null, { status: 500 }));
      globalThis.fetch = provider as unknown as typeof fetch;
      const fetchMetadata = Object.assign(
        async () => {
          if (change === "delete")
            await db.delete(links).where(eq(links.id, link.id));
          else
            await db
              .update(linkScrapes)
              .set({ scrapeLease: "new-owner" })
              .where(eq(linkScrapes.linkId, link.id));
          return new Response(null, { status: 200 });
        },
        { preconnect: originalFetch.preconnect },
      );

      await processScrapeImplementation(
        { linkId: link.id, userId: "user_a", key: "scrapes/test.md" },
        {
          DB: testDb.database,
          SCRAPE_CONTENT: {} as R2Bucket,
          FIRECRAWL_API_KEY: "test",
          metadataFetch: fetchMetadata,
        },
      );
      expect(provider).not.toHaveBeenCalled();
      const stored = await db.select().from(links).where(eq(links.id, link.id));
      expect(stored).toHaveLength(change === "delete" ? 0 : 1);
    });
  }
  it("recovers pending jobs from D1 after an enqueue failure", async () => {
    const link = await createLink({
      userId: "user_a",
      url: "https://example.com",
      title: "Example",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "scrapes/test.md",
    });
    const send = mock(async () => {});
    await recoverPendingScrapes({
      DB: testDb.database,
      SCRAPE_QUEUE: { send },
    });
    expect(send).toHaveBeenCalledWith({
      linkId: link.id,
      userId: "user_a",
      key: "scrapes/test.md",
    });
  });
  it("automatically recovers transient failures after the retry delay", async () => {
    const db = getDb(testDb.database);
    const link = await createLink({
      userId: "user_a",
      url: "https://example.com",
      title: "Example",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "scrapes/test.md",
    });
    const fetcher = mock(async () => new Response(null, { status: 429 }));
    globalThis.fetch = fetcher as unknown as typeof fetch;
    const ack = mock(() => {}),
      retry = mock(() => {});
    const job = { linkId: link.id, userId: "user_a", key: "scrapes/test.md" };
    const env = {
      DB: testDb.database,
      SCRAPE_CONTENT: {} as R2Bucket,
      FIRECRAWL_API_KEY: "test",
    } as AppEnv["Bindings"];
    const batch = {
      messages: [{ body: job, attempts: 4, ack, retry }],
    } as unknown as MessageBatch<ScrapeJob>;
    await worker.queue(batch, { ...env, metadataFetch } as AppEnv["Bindings"]);
    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    const stored = await db
      .select()
      .from(linkScrapes)
      .where(eq(linkScrapes.linkId, link.id))
      .get();
    expect(stored).toMatchObject({
      scrapeStatus: "pending",
      scrapeAttempts: 1,
      scrapedAt: null,
    });
    expect(stored!.scrapeRetryAt!).toBeGreaterThan(
      Math.floor(Date.now() / 1000),
    );
    const send = mock(async () => {});
    await recoverPendingScrapes({
      DB: testDb.database,
      SCRAPE_QUEUE: { send },
    });
    await worker.queue(batch, { ...env, metadataFetch } as AppEnv["Bindings"]);
    expect(send).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
    await db
      .update(linkScrapes)
      .set({ scrapeRetryAt: 0 })
      .where(eq(linkScrapes.linkId, link.id));
    await recoverPendingScrapes({
      DB: testDb.database,
      SCRAPE_QUEUE: { send },
    });
    expect(send).toHaveBeenCalledWith(job);
    globalThis.fetch = mock(async () =>
      Response.json({ success: true, data: { markdown: "# Page" } }),
    ) as unknown as typeof fetch;
    env.SCRAPE_CONTENT = { put: mock(async () => null) } as unknown as R2Bucket;
    await worker.queue(batch, { ...env, metadataFetch } as AppEnv["Bindings"]);
    expect(
      await db
        .select()
        .from(linkScrapes)
        .where(eq(linkScrapes.linkId, link.id))
        .get(),
    ).toMatchObject({ scrapeStatus: "complete", scrapeRetryAt: null });
  });

  it("increases retry delays and caps them at six hours", async () => {
    const db = getDb(testDb.database);
    const link = await createLink({
      userId: "user_a",
      url: "https://example.com",
      title: "Example",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "scrapes/test.md",
    });
    globalThis.fetch = mock(
      async () => new Response(null, { status: 503 }),
    ) as unknown as typeof fetch;
    const env = {
      DB: testDb.database,
      SCRAPE_CONTENT: {} as R2Bucket,
      FIRECRAWL_API_KEY: "test",
    };
    const job = { linkId: link.id, userId: "user_a", key: "scrapes/test.md" };
    for (const [attempts, delay] of [
      [0, 60],
      [1, 120],
      [3, 480],
    ] as const) {
      await db
        .update(linkScrapes)
        .set({ scrapeAttempts: attempts, scrapeRetryAt: 0 })
        .where(eq(linkScrapes.linkId, link.id));
      const before = Math.floor(Date.now() / 1000);
      await processScrape(job, env);
      const after = Math.floor(Date.now() / 1000);
      const stored = await db
        .select()
        .from(linkScrapes)
        .where(eq(linkScrapes.linkId, link.id))
        .get();
      expect(stored!.scrapeRetryAt!).toBeGreaterThanOrEqual(before + delay);
      expect(stored!.scrapeRetryAt!).toBeLessThan(after + delay * 2);
    }
  });

  it("recovers an abandoned lease after it expires", async () => {
    const db = getDb(testDb.database);
    const link = await createLink({
      userId: "user_a",
      url: "https://example.com",
      title: "Example",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "scrapes/test.md",
      scrapeLease: "abandoned",
      scrapeLeaseUntil: Math.floor(Date.now() / 1000) + 60,
    });
    const send = mock(async () => {});
    await recoverPendingScrapes({
      DB: testDb.database,
      SCRAPE_QUEUE: { send },
    });
    expect(send).not.toHaveBeenCalled();
    await db
      .update(linkScrapes)
      .set({ scrapeLeaseUntil: 0 })
      .where(eq(linkScrapes.linkId, link.id));
    await recoverPendingScrapes({
      DB: testDb.database,
      SCRAPE_QUEUE: { send },
    });
    expect(send).toHaveBeenCalledWith({
      linkId: link.id,
      userId: "user_a",
      key: "scrapes/test.md",
    });
  });

  it("asks the queue to retry if D1 cannot claim a job", async () => {
    const ack = mock(() => {}),
      retry = mock(() => {});
    const db = new Proxy(testDb.database, {
      get(target, prop) {
        if (prop === "prepare")
          return () => {
            throw new Error("D1 unavailable");
          };
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const env = {
      DB: db,
      SCRAPE_CONTENT: {} as R2Bucket,
      FIRECRAWL_API_KEY: "test",
    } as AppEnv["Bindings"];
    const batch = {
      messages: [
        {
          body: { linkId: 1, userId: "user_a", key: "scrapes/test.md" },
          attempts: 1,
          ack,
          retry,
        },
      ],
    } as unknown as MessageBatch<ScrapeJob>;
    await worker.queue(batch, { ...env, metadataFetch } as AppEnv["Bindings"]);
    expect(ack).not.toHaveBeenCalled();
    expect(retry).toHaveBeenCalledWith({ delaySeconds: 60 });
  });

  it("recovers after D1 fails to persist the result and the lease expires", async () => {
    const db = getDb(testDb.database);
    const link = await createLink({
      userId: "user_a",
      url: "https://example.com",
      title: "Example",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "scrapes/test.md",
    });
    let updates = 0;
    const unavailable = new Proxy(testDb.database, {
      get(target, prop) {
        if (prop === "prepare")
          return (query: string) => {
            if (query.startsWith('update "link_scrapes"') && ++updates === 2)
              throw new Error("D1 unavailable");
            return target.prepare(query);
          };
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    globalThis.fetch = mock(
      async () => new Response(null, { status: 503 }),
    ) as unknown as typeof fetch;
    const ack = mock(() => {}),
      retry = mock(() => {});
    const job = { linkId: link.id, userId: "user_a", key: "scrapes/test.md" };
    const env = {
      DB: unavailable,
      SCRAPE_CONTENT: {} as R2Bucket,
      FIRECRAWL_API_KEY: "test",
    } as AppEnv["Bindings"];
    const batch = {
      messages: [{ body: job, attempts: 1, ack, retry }],
    } as unknown as MessageBatch<ScrapeJob>;
    await worker.queue(batch, { ...env, metadataFetch } as AppEnv["Bindings"]);
    expect(ack).not.toHaveBeenCalled();
    expect(retry).toHaveBeenCalled();
    expect(
      (
        await db
          .select()
          .from(linkScrapes)
          .where(eq(linkScrapes.linkId, link.id))
          .get()
      )?.scrapeLease,
    ).toBeTruthy();
    await db
      .update(linkScrapes)
      .set({ scrapeLeaseUntil: 0 })
      .where(eq(linkScrapes.linkId, link.id));
    const send = mock(async () => {});
    await recoverPendingScrapes({
      DB: testDb.database,
      SCRAPE_QUEUE: { send },
    });
    expect(send).toHaveBeenCalledWith(job);
    globalThis.fetch = mock(async () =>
      Response.json({ success: true, data: { markdown: "# Page" } }),
    ) as unknown as typeof fetch;
    await processScrape(job, {
      DB: testDb.database,
      SCRAPE_CONTENT: { put: mock(async () => null) } as unknown as R2Bucket,
      FIRECRAWL_API_KEY: "test",
    });
    expect(
      (
        await db
          .select()
          .from(linkScrapes)
          .where(eq(linkScrapes.linkId, link.id))
          .get()
      )?.scrapeStatus,
    ).toBe("complete");
  });

  it("cleans up content when a link is deleted during the R2 write", async () => {
    const db = getDb(testDb.database);
    const link = await createLink({
      userId: "user_a",
      url: "https://example.com",
      title: "Example",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "scrapes/test.md",
    });
    const remove = mock(async () => {});
    const bucket = {
      put: mock(async () => {
        await db.delete(links).where(eq(links.id, link.id));
        return null;
      }),
      delete: remove,
    } as unknown as R2Bucket;
    globalThis.fetch = mock(async () =>
      Response.json({ success: true, data: { markdown: "# Page" } }),
    ) as unknown as typeof fetch;
    await processScrape(
      { linkId: link.id, userId: "user_a", key: "scrapes/test.md" },
      {
        DB: testDb.database,
        SCRAPE_CONTENT: bucket,
        FIRECRAWL_API_KEY: "test",
      },
    );
    expect(await db.select().from(scrapeCleanup)).toHaveLength(1);
    await db.update(scrapeCleanup).set({ notBefore: 0 });
    await cleanupScrapeObjects({ DB: testDb.database, SCRAPE_CONTENT: bucket });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(await db.select().from(scrapeCleanup)).toHaveLength(0);
  });

  it("limits simultaneous Firecrawl requests across jobs", async () => {
    const first = await createLink({
      userId: "user_a",
      url: "https://example.com/1",
      title: "One",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "one",
    });
    const second = await createLink({
      userId: "user_a",
      url: "https://example.com/2",
      title: "Two",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "two",
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetcher = mock(async () => {
      await gate;
      return Response.json({ success: true, data: { markdown: "# Page" } });
    });
    globalThis.fetch = fetcher as unknown as typeof fetch;
    const env = {
      DB: testDb.database,
      SCRAPE_CONTENT: { put: mock(async () => null) } as unknown as R2Bucket,
      FIRECRAWL_API_KEY: "test",
      FIRECRAWL_MAX_CONCURRENCY: "1",
    };
    const task = processScrape(
      { linkId: first.id, userId: "user_a", key: "one" },
      env,
    );
    while (fetcher.mock.calls.length === 0)
      await new Promise((resolve) => setTimeout(resolve, 5));
    await processScrape(
      { linkId: second.id, userId: "user_a", key: "two" },
      env,
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    const state = await getDb(testDb.database)
      .select()
      .from(linkScrapes)
      .where(eq(linkScrapes.linkId, second.id))
      .get();
    expect(state).toMatchObject({ scrapeStatus: "pending", scrapeAttempts: 0 });
    expect(state!.scrapeRetryAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
    release();
    await task;
  });

  it("defers requests when the configured minute limit is reached", async () => {
    const env = {
      DB: testDb.database,
      SCRAPE_CONTENT: { put: mock(async () => null) } as unknown as R2Bucket,
      FIRECRAWL_API_KEY: "test",
      FIRECRAWL_REQUESTS_PER_MINUTE: "1",
    };
    const first = await createLink({
      userId: "user_a",
      url: "https://example.com/1",
      title: "One",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "one",
    });
    const second = await createLink({
      userId: "user_a",
      url: "https://example.com/2",
      title: "Two",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "two",
    });
    const fetcher = mock(async () =>
      Response.json({ success: true, data: { markdown: "# Page" } }),
    );
    globalThis.fetch = fetcher as unknown as typeof fetch;
    await processScrape(
      { linkId: first.id, userId: "user_a", key: "one" },
      env,
    );
    await processScrape(
      { linkId: second.id, userId: "user_a", key: "two" },
      env,
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(
      await getDb(testDb.database)
        .select()
        .from(linkScrapes)
        .where(eq(linkScrapes.linkId, second.id))
        .get(),
    ).toMatchObject({ scrapeStatus: "pending", scrapeAttempts: 0 });
  });

  it("stops retrying permanent failures", async () => {
    const db = getDb(testDb.database);
    const link = await createLink({
      userId: "user_a",
      url: "https://example.com",
      title: "Example",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "scrapes/test.md",
    });
    globalThis.fetch = mock(
      async () => new Response(null, { status: 403 }),
    ) as unknown as typeof fetch;
    const job = { linkId: link.id, userId: "user_a", key: "scrapes/test.md" };
    await processScrape(job, {
      DB: testDb.database,
      SCRAPE_CONTENT: {} as R2Bucket,
      FIRECRAWL_API_KEY: "test",
    });
    expect(
      await db
        .select()
        .from(linkScrapes)
        .where(eq(linkScrapes.linkId, link.id))
        .get(),
    ).toMatchObject({ scrapeStatus: "failed", scrapeRetryAt: null });
    const send = mock(async () => {});
    await recoverPendingScrapes({
      DB: testDb.database,
      SCRAPE_QUEUE: { send },
    });
    expect(send).not.toHaveBeenCalled();
  });
  it("stores markdown in R2 and metadata in D1", async () => {
    const link = await createLink({
      userId: "user_a",
      url: "https://example.com",
      title: "example.com",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "scrapes/test.md",
    });
    const put = mock(async () => null);
    const bucket = { put, delete: mock(async () => {}) } as unknown as R2Bucket;
    globalThis.fetch = mock(async () =>
      Response.json({
        success: true,
        data: {
          markdown: "# Page",
          metadata: { title: "Page", description: "Summary" },
        },
      }),
    ) as unknown as typeof fetch;
    const before = Math.floor(Date.now() / 1000) * 1000;
    await processScrape(
      { linkId: link.id, userId: "user_a", key: "scrapes/test.md" },
      {
        DB: testDb.database,
        SCRAPE_CONTENT: bucket,
        FIRECRAWL_API_KEY: "test",
      },
    );
    const after = Date.now();
    const saved = await getDb(testDb.database)
      .select()
      .from(linkScrapes)
      .where(eq(linkScrapes.linkId, link.id))
      .get();
    expect(saved?.scrapedAt).toBeInstanceOf(Date);
    expect(saved!.scrapedAt!.getTime()).toBeGreaterThanOrEqual(before);
    expect(saved!.scrapedAt!.getTime()).toBeLessThanOrEqual(after);
    expect(put).toHaveBeenCalledWith(
      expect.stringMatching(/^scrapes\/test\.md\//),
      "# Page",
      { httpMetadata: { contentType: "text/markdown; charset=utf-8" } },
    );
    expect(
      await getDb(testDb.database)
        .select()
        .from(links)
        .where(eq(links.id, link.id))
        .get(),
    ).toMatchObject({ title: "Page", description: "Summary" });
    expect(
      await getDb(testDb.database)
        .select()
        .from(linkScrapes)
        .where(eq(linkScrapes.linkId, link.id))
        .get(),
    ).toMatchObject({ scrapeStatus: "complete" });
    await processScrape(
      { linkId: link.id, userId: "user_a", key: "scrapes/test.md" },
      {
        DB: testDb.database,
        SCRAPE_CONTENT: bucket,
        FIRECRAWL_API_KEY: "test",
      },
    );
    expect(put).toHaveBeenCalledTimes(1);
    expect(
      await getDb(testDb.database).select().from(scrapeCleanup),
    ).toHaveLength(0);
  });

  it("does not process simultaneous deliveries of the same job twice", async () => {
    const link = await createLink({
      userId: "user_a",
      url: "https://example.com",
      title: "Example",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "scrapes/test.md",
    });
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetcher = mock(async () => {
      await wait;
      return Response.json({ success: true, data: { markdown: "# Page" } });
    });
    globalThis.fetch = fetcher as unknown as typeof fetch;
    const put = mock(async () => null);
    const env = {
      DB: testDb.database,
      SCRAPE_CONTENT: { put } as unknown as R2Bucket,
      FIRECRAWL_API_KEY: "test",
    };
    const job = { linkId: link.id, userId: "user_a", key: "scrapes/test.md" };
    const first = processScrape(job, env);
    while (fetcher.mock.calls.length === 0)
      await new Promise((resolve) => setTimeout(resolve, 5));
    await processScrape(job, env);
    release();
    await first;
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledTimes(1);
  });

  it("removes old cleanup records for files still referenced by links", async () => {
    const db = getDb(testDb.database);
    await createLink({
      userId: "user_a",
      url: "https://example.com",
      title: "Example",
      host: "example.com",
      scrapeContentKey: "active",
    });
    await db.insert(scrapeCleanup).values({ key: "active", notBefore: 0 });
    const remove = mock(async () => {});
    await cleanupScrapeObjects({
      DB: testDb.database,
      SCRAPE_CONTENT: { delete: remove } as unknown as R2Bucket,
    });
    expect(remove).not.toHaveBeenCalled();
    expect(await db.select().from(scrapeCleanup)).toHaveLength(0);
  });

  it("keeps failed R2 cleanup for another attempt", async () => {
    const db = getDb(testDb.database);
    await db.insert(scrapeCleanup).values({ key: "orphan", notBefore: 0 });
    const remove = mock(async () => {
      throw new Error("R2 unavailable");
    });
    const bucket = { delete: remove } as unknown as R2Bucket;
    await expect(
      cleanupScrapeObjects({ DB: testDb.database, SCRAPE_CONTENT: bucket }),
    ).rejects.toThrow();
    expect(await db.select().from(scrapeCleanup)).toHaveLength(1);
    await cleanupScrapeObjects({
      DB: testDb.database,
      SCRAPE_CONTENT: { delete: async () => {} } as unknown as R2Bucket,
    });
    expect(await db.select().from(scrapeCleanup)).toHaveLength(0);
  });

  it("ignores a job for another user or a deleted link", async () => {
    const link = await createLink({
      userId: "user_a",
      url: "https://example.com",
      title: "Example",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "scrapes/test.md",
    });
    const put = mock(async () => null);
    const bucket = { put, delete: mock(async () => {}) } as unknown as R2Bucket;
    const fetcher = mock(async () =>
      Response.json({ success: true, data: { markdown: "# Page" } }),
    );
    globalThis.fetch = fetcher as unknown as typeof fetch;
    const env = {
      DB: testDb.database,
      SCRAPE_CONTENT: bucket,
      FIRECRAWL_API_KEY: "test",
    };
    await processScrape(
      { linkId: link.id, userId: "user_b", key: "scrapes/test.md" },
      env,
    );
    await getDb(testDb.database).delete(links).where(eq(links.id, link.id));
    await processScrape(
      { linkId: link.id, userId: "user_a", key: "scrapes/test.md" },
      env,
    );
    expect(fetcher).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it("removes a newly written object if the link was deleted during scraping", async () => {
    const link = await createLink({
      userId: "user_a",
      url: "https://example.com",
      title: "Example",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "scrapes/test.md",
    });
    const remove = mock(async () => {});
    const bucket = {
      put: mock(async () => null),
      delete: remove,
    } as unknown as R2Bucket;
    globalThis.fetch = mock(async () => {
      await getDb(testDb.database).delete(links).where(eq(links.id, link.id));
      return Response.json({ success: true, data: { markdown: "# Page" } });
    }) as unknown as typeof fetch;
    await processScrape(
      { linkId: link.id, userId: "user_a", key: "scrapes/test.md" },
      {
        DB: testDb.database,
        SCRAPE_CONTENT: bucket,
        FIRECRAWL_API_KEY: "test",
      },
    );
    await getDb(testDb.database).update(scrapeCleanup).set({ notBefore: 0 });
    await cleanupScrapeObjects({ DB: testDb.database, SCRAPE_CONTENT: bucket });
    expect(remove).toHaveBeenCalledWith(
      expect.stringMatching(/^scrapes\/test\.md\//),
    );
  });
});

describe("scrape retry policy", () => {
  it("honors Retry-After and keeps retrying temporary failures at a bounded rate", async () => {
    const db = getDb(testDb.database);
    const link = await createLink({
      userId: "user_a",
      url: "https://example.com",
      title: "Example",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "scrapes/test.md",
    });
    globalThis.fetch = mock(
      async () =>
        new Response(null, { status: 429, headers: { "Retry-After": "900" } }),
    ) as unknown as typeof fetch;
    const env = {
      DB: testDb.database,
      SCRAPE_CONTENT: {} as R2Bucket,
      FIRECRAWL_API_KEY: "test",
    };
    const job = { linkId: link.id, userId: "user_a", key: "scrapes/test.md" };
    const before = Math.floor(Date.now() / 1000);
    await processScrape(job, env);
    let state = await db
      .select()
      .from(linkScrapes)
      .where(eq(linkScrapes.linkId, link.id))
      .get();
    expect(state).toMatchObject({
      scrapeStatus: "pending",
      scrapeAttempts: 1,
      scrapeError: "request_failed:429",
    });
    expect(state!.scrapeRetryAt!).toBeGreaterThanOrEqual(before + 900);
    await db
      .update(linkScrapes)
      .set({ scrapeAttempts: 4, scrapeRetryAt: 0 })
      .where(eq(linkScrapes.linkId, link.id));
    await processScrape(job, env);
    state = await db
      .select()
      .from(linkScrapes)
      .where(eq(linkScrapes.linkId, link.id))
      .get();
    expect(state).toMatchObject({
      scrapeStatus: "pending",
      scrapeAttempts: 5,
    });
    expect(state!.scrapeRetryAt!).toBeGreaterThanOrEqual(before + 21600);
  });
});

describe("scrape failure logs", () => {
  it("identifies provider rate limiting and the saved retry without exposing private data", async () => {
    const db = getDb(testDb.database);
    const link = await createLink({
      userId: "private-user",
      url: "https://example.com/private-path",
      title: "Example",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "private-key",
    });
    globalThis.fetch = mock(
      async () =>
        new Response("private provider body", {
          status: 429,
          headers: { "Retry-After": "900" },
        }),
    ) as unknown as typeof fetch;
    const spy = spyOn(console, "error").mockImplementation(() => {});
    try {
      await processScrape(
        { linkId: link.id, userId: "private-user", key: "private-key" },
        {
          DB: testDb.database,
          SCRAPE_CONTENT: {} as R2Bucket,
          FIRECRAWL_API_KEY: "private-secret",
        },
      );
      const log = spy.mock.calls[0][0] as Record<string, unknown>;
      expect(log).toMatchObject({
        event: "scrape_processing_failed",
        linkId: link.id,
        phase: "provider_request",
        statusSource: "firecrawl",
        httpStatus: 429,
        attempt: 1,
        maxAttempts: null,
        retryable: true,
        stateUpdated: true,
      });
      const state = await db
        .select()
        .from(linkScrapes)
        .where(eq(linkScrapes.linkId, link.id))
        .get();
      expect(log.retryAt).toBe(
        new Date(state!.scrapeRetryAt! * 1000).toISOString(),
      );
      expect(log.retryDelaySeconds as number).toBeGreaterThanOrEqual(900);
      expect(JSON.stringify(log)).not.toContain("private");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("background metadata failure", () => {
  it("keeps the saved link and rejects an unsafe redirect without calling Firecrawl", async () => {
    const db = getDb(testDb.database);
    const link = await createLink({
      userId: "user_a",
      url: "https://example.com/start",
      title: "example.com",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "job",
    });
    const providerFetch = mock(async () => new Response(null, { status: 500 }));
    globalThis.fetch = providerFetch as unknown as typeof fetch;
    const unsafe = Object.assign(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1/private" },
        }),
      { preconnect: globalThis.fetch.preconnect },
    );
    await processScrapeImplementation(
      { linkId: link.id, userId: "user_a", key: "job" },
      {
        DB: testDb.database,
        SCRAPE_CONTENT: {} as R2Bucket,
        FIRECRAWL_API_KEY: "test",
        metadataFetch: unsafe,
      },
    );
    expect(providerFetch).not.toHaveBeenCalled();
    expect(
      await db.select().from(links).where(eq(links.id, link.id)).get(),
    ).toMatchObject({ url: "https://example.com/start", title: "example.com" });
    expect(
      await db
        .select()
        .from(linkScrapes)
        .where(eq(linkScrapes.linkId, link.id))
        .get(),
    ).toMatchObject({ scrapeStatus: "failed", scrapeError: "unsafe_redirect" });
  });
  it("keeps the link and schedules a retry when metadata fetch fails", async () => {
    const db = getDb(testDb.database);
    const link = await createLink({
      userId: "user_a",
      url: "https://example.com/offline",
      title: "example.com",
      host: "example.com",
      scrapeStatus: "pending",
      scrapeKey: "job",
    });
    const offline = Object.assign(
      async () => {
        throw new Error("offline");
      },
      { preconnect: globalThis.fetch.preconnect },
    );
    await processScrapeImplementation(
      { linkId: link.id, userId: "user_a", key: "job" },
      {
        DB: testDb.database,
        SCRAPE_CONTENT: {} as R2Bucket,
        FIRECRAWL_API_KEY: "test",
        metadataFetch: offline,
      },
    );
    expect(
      await db.select().from(links).where(eq(links.id, link.id)).get(),
    ).toMatchObject({ url: "https://example.com/offline" });
    const scrape = await db
      .select()
      .from(linkScrapes)
      .where(eq(linkScrapes.linkId, link.id))
      .get();
    expect(scrape).toMatchObject({
      scrapeStatus: "pending",
      scrapeAttempts: 1,
      scrapeError: "metadata_fetch_failed",
    });
    expect(scrape!.scrapeRetryAt!).toBeGreaterThan(
      Math.floor(Date.now() / 1000),
    );
  });
});
