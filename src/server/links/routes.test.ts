import { eq } from "drizzle-orm";
import { describe, expect, it, spyOn } from "bun:test";
import { Hono } from "hono";
import { useTestDatabase } from "../../../test/database";
import { createLinksRoutes } from "./routes";
import type { AppEnv } from "../middlewares/auth";
import { getDb } from "../db/db";
import {
  links,
  linkScrapes,
  scrapeCleanup,
  linkEnrichments,
  tags,
  linkTags,
} from "../db/schema";

const testDb = useTestDatabase();
const fetchPage = async () =>
  new Response(
    '<title>Example</title><meta name="description" content="A link">',
    {
      headers: { "content-type": "text/html" },
    },
  );
const app = new Hono<AppEnv>()
  .use("*", async (c, next) => {
    c.set("userId", "user_test");
    await next();
  })
  .route("/api/links", createLinksRoutes(fetchPage));
const bindings = {
  SCRAPE_QUEUE: { send: async () => {} },
  SCRAPE_CONTENT: { delete: async () => {} },
};
const allowSaves = { limit: async () => ({ success: true }) };
const request = (path: string, init?: RequestInit) =>
  app.request(path, init, {
    ...bindings,
    DB: testDb.database,
    LINK_SAVE_LIMITER: allowSaves,
  });
const addLink = (url: string) =>
  request("/api/links", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url }),
  });

describe("links endpoints", () => {
  it("enqueues a scrape for the newly saved link", async () => {
    const jobs: { linkId: number; userId: string; key: string }[] = [];
    const response = await app.request(
      "/api/links",
      { method: "POST", body: JSON.stringify({ url: "https://example.com" }) },
      {
        ...bindings,
        DB: testDb.database,
        LINK_SAVE_LIMITER: allowSaves,
        SCRAPE_QUEUE: {
          send: async (job: (typeof jobs)[number]) => {
            jobs.push(job);
          },
        },
      },
    );
    expect(response.status).toBe(201);
    const saved = (await response.json()) as {
      id: number;
      scrapeStatus: string;
      scrapeKey: string;
    };
    expect(saved.scrapeStatus).toBe("pending");
    expect(jobs).toEqual([
      { linkId: saved.id, userId: "user_test", key: saved.scrapeKey },
    ]);
  });
  it("persists R2 cleanup when deleting a completed link", async () => {
    const db = getDb(testDb.database);
    const [link] = await db
      .insert(links)
      .values({
        userId: "user_test",
        url: "https://example.com",
        host: "example.com",
        title: "Example",
      })
      .returning();
    await db.insert(linkScrapes).values({
      linkId: link.id,
      scrapeStatus: "complete",
      scrapeContentKey: "scrapes/object",
    });
    await db
      .insert(scrapeCleanup)
      .values({ key: "scrapes/object", notBefore: 9999999999 });
    expect(
      (await request(`/api/links/${link.id}`, { method: "DELETE" })).status,
    ).toBe(204);
    const cleanup = await db.select().from(scrapeCleanup);
    expect(cleanup).toHaveLength(1);
    expect(cleanup[0].key).toBe("scrapes/object");
    expect(cleanup[0].notBefore).toBeLessThan(9999999999);
  });
  it("searches title, host and description within the current user's links", async () => {
    await getDb(testDb.database)
      .insert(links)
      .values([
        {
          userId: "user_test",
          url: "https://example.com/a",
          host: "example.com",
          title: "Astro Guide",
          description: null,
        },
        {
          userId: "user_test",
          url: "https://astro.dev/",
          host: "astro.dev",
          title: "Other",
          description: null,
        },
        {
          userId: "user_test",
          url: "https://example.com/c",
          host: "example.com",
          title: "Third",
          description: "Learning ASTRO",
        },
        {
          userId: "other_user",
          url: "https://example.com/private",
          host: "example.com",
          title: "Astro private",
        },
      ]);
    const first = (await (
      await request("/api/links?q=astro&limit=2")
    ).json()) as { items: { title: string }[]; hasMore: boolean };
    const second = (await (
      await request("/api/links?q=astro&limit=2&page=2")
    ).json()) as { items: { title: string }[]; hasMore: boolean };
    expect(first.items).toHaveLength(2);
    expect(first.hasMore).toBe(true);
    expect(second.items).toHaveLength(1);
    expect(
      [...first.items, ...second.items].map((item) => item.title),
    ).not.toContain("Astro private");
    const none = (await (await request("/api/links?q=%25")).json()) as {
      items: unknown[];
    };
    expect(none.items).toHaveLength(0);
    expect((await request(`/api/links?q=${"a".repeat(201)}`)).status).toBe(400);
  });
  it("searches enrichment and tags, updates the index, and isolates users", async () => {
    const db = getDb(testDb.database);
    const [own, other] = await db
      .insert(links)
      .values([
        {
          userId: "user_test",
          url: "https://example.com/own",
          title: "First",
          host: "example.com",
        },
        {
          userId: "other_user",
          url: "https://example.com/other",
          title: "Private",
          host: "example.com",
        },
      ])
      .returning();
    await db.insert(linkEnrichments).values([
      {
        linkId: own.id,
        contentKey: "one",
        summary: "Космічна подорож",
        keyPoints: ["Quantum galaxies"],
      },
      { linkId: other.id, contentKey: "two", summary: "Космічна подорож" },
    ]);
    const [tag] = await db
      .insert(tags)
      .values({
        userId: "user_test",
        name: "Astronomy",
        normalized: "astronomy",
      })
      .returning();
    await db.insert(linkTags).values({ linkId: own.id, tagId: tag.id });
    const search = async (term: string) =>
      (
        (await (
          await request(`/api/links?q=${encodeURIComponent(term)}`)
        ).json()) as { items: { id: number }[] }
      ).items.map((item) => item.id);
    expect(await search("КОСМІЧ")).toEqual([own.id]);
    expect(await search("quantum")).toEqual([own.id]);
    expect(await search("astron")).toEqual([own.id]);
    await db
      .update(linkEnrichments)
      .set({ summary: "Ocean", keyPoints: [] })
      .where(eq(linkEnrichments.linkId, own.id));
    expect(await search("quantum")).toEqual([]);
    expect(await search("ocean")).toEqual([own.id]);
    await db.delete(linkTags).where(eq(linkTags.linkId, own.id));
    expect(await search("astron")).toEqual([]);
    expect(await search('" OR *')).toEqual([]);
  });
  it("exports every user's bookmarks safely and without caching", async () => {
    const empty = await request("/api/links/export");
    expect(await empty.text()).toContain("<!DOCTYPE NETSCAPE-Bookmark-file-1>");
    const records = [
      ...Array.from({ length: 101 }, (_, i) => ({
        userId: "user_test",
        url: `https://example.com/${i}`,
        host: "example.com",
        title: `Link ${i}`,
      })),
      {
        userId: "user_test",
        url: 'https://example.com/?q=1&x="value"',
        host: "example.com",
        title: '<script>alert("x")</script>',
      },
      {
        userId: "another_user",
        url: "https://private.example.com/",
        host: "private.example.com",
        title: "Other user",
      },
    ];
    for (let i = 0; i < records.length; i += 10)
      await getDb(testDb.database)
        .insert(links)
        .values(records.slice(i, i + 10));
    const response = await request("/api/links/export");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-disposition")).toContain(
      "attachment;",
    );
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    expect((html.match(/<DT><A /g) ?? []).length).toBe(102);
    expect(html).toContain("Link 100");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html).toContain("?q=1&amp;x=&quot;value&quot;");
    expect(html).not.toContain("private.example.com");
    expect(html).not.toContain("<script>");
  });
  it("logs a safe reason for a failed page fetch", async () => {
    const log = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const testApp = new Hono<AppEnv>()
        .use("*", async (c, next) => {
          c.set("userId", "private-user");
          await next();
        })
        .route(
          "/api/links",
          createLinksRoutes(async () => new Response(null, { status: 404 })),
        );
      const response = await testApp.request(
        "/api/links",
        {
          method: "POST",
          body: JSON.stringify({
            url: "https://example.com/private?token=secret",
          }),
        },
        { ...bindings, DB: testDb.database, LINK_SAVE_LIMITER: allowSaves },
      );
      expect(response.status).toBe(502);
      expect(log).toHaveBeenCalledWith({
        event: "link_save_failed",
        reason: "page_not_found",
      });
      expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
      expect(JSON.stringify(log.mock.calls)).not.toContain("private-user");
    } finally {
      log.mockRestore();
    }
  });
  it("limits save attempts per authenticated user before fetching", async () => {
    const counts = new Map<string, number>();
    let fetches = 0;
    const limiter = {
      limit: async ({ key }: { key: string }) => {
        const count = (counts.get(key) ?? 0) + 1;
        counts.set(key, count);
        return { success: count <= 10 };
      },
    };
    const testApp = new Hono<AppEnv>()
      .use("*", async (c, next) => {
        c.set("userId", c.req.header("test-user") ?? "alice");
        await next();
      })
      .route(
        "/api/links",
        createLinksRoutes(async () => {
          fetches++;
          return new Response("ok");
        }),
      );
    const save = (user: string) =>
      testApp.request(
        "/api/links",
        {
          method: "POST",
          headers: { "test-user": user },
          body: JSON.stringify({ url: "https://example.com" }),
        },
        { ...bindings, DB: testDb.database, LINK_SAVE_LIMITER: limiter },
      );
    for (let i = 0; i < 10; i++) expect((await save("alice")).status).toBe(201);
    const limited = await save("alice");
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({
      error: "Too many link saves. Please try again later.",
    });
    expect(fetches).toBe(10);
    expect((await save("bob")).status).toBe(201);
    expect(fetches).toBe(11);
  });

  it("fails closed if the rate limiter is unavailable", async () => {
    let fetched = false;
    const testApp = new Hono<AppEnv>()
      .use("*", async (c, next) => {
        c.set("userId", "alice");
        await next();
      })
      .route(
        "/api/links",
        createLinksRoutes(async () => {
          fetched = true;
          return new Response("ok");
        }),
      );
    const response = await testApp.request(
      "/api/links",
      { method: "POST", body: JSON.stringify({ url: "https://example.com" }) },
      {
        ...bindings,
        DB: testDb.database,
        LINK_SAVE_LIMITER: {
          limit: async () => {
            throw new Error("unavailable");
          },
        },
      },
    );
    expect(response.status).toBe(503);
    expect(fetched).toBe(false);
  });

  it("enforces URL and streamed body size limits", async () => {
    const base = "https://example.com/";
    expect((await addLink(base + "a".repeat(2048 - base.length))).status).toBe(
      201,
    );
    expect((await addLink(base + "a".repeat(2049 - base.length))).status).toBe(
      400,
    );

    const json = JSON.stringify({ url: base });
    const atLimit = json + " ".repeat(8192 - json.length);
    expect(
      (await request("/api/links", { method: "POST", body: atLimit })).status,
    ).toBe(201);
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(atLimit.slice(0, 4000)));
        controller.enqueue(encoder.encode(atLimit.slice(4000) + " "));
        controller.close();
      },
    });
    const response = await request("/api/links", {
      method: "POST",
      body: stream,
      headers: { "content-length": "1" },
    });
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({
      error: "Request body must not exceed 8 KB",
    });
    const list = (await (await request("/api/links")).json()) as {
      items: unknown[];
    };
    expect(list.items).toHaveLength(2);
  });
  it("creates a link, paginates results, and deletes a link", async () => {
    const first = await addLink("https://example.com/one");
    const second = await addLink("https://example.com/two");
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    const firstLink = (await first.json()) as { id: number; title: string };
    const secondLink = (await second.json()) as { id: number };
    expect(firstLink.title).toBe("Example");
    const page1 = (await (
      await request("/api/links?page=1&limit=1")
    ).json()) as { items: { id: number }[]; hasMore: boolean };
    const page2 = (await (
      await request("/api/links?page=2&limit=1")
    ).json()) as { items: { id: number }[]; hasMore: boolean };
    expect(page1.items.map((item) => item.id)).toEqual([secondLink.id]);
    expect(page1.hasMore).toBe(true);
    expect(page2.items.map((item) => item.id)).toEqual([firstLink.id]);
    expect(page2.hasMore).toBe(false);
    expect(
      (await request(`/api/links/${firstLink.id}`, { method: "DELETE" }))
        .status,
    ).toBe(204);
    expect(
      (await request(`/api/links/${firstLink.id}`, { method: "DELETE" }))
        .status,
    ).toBe(404);
    const remaining = (await (await request("/api/links")).json()) as {
      items: { id: number }[];
    };
    expect(remaining.items.map((item) => item.id)).toEqual([secondLink.id]);
  });

  it("rejects malformed inputs", async () => {
    expect((await addLink("ftp://example.com/")).status).toBe(400);
    const privateAddress = await addLink("http://127.0.0.1/");
    expect(privateAddress.status).toBe(400);
    expect(await privateAddress.json()).toEqual({
      error: "Please enter a public HTTP or HTTPS URL.",
    });
    expect(
      (await request("/api/links", { method: "POST", body: "{" })).status,
    ).toBe(400);
    expect((await request("/api/links?page=0")).status).toBe(400);
    expect((await request("/api/links?limit=101")).status).toBe(400);
    expect(
      (await request("/api/links/nope", { method: "DELETE" })).status,
    ).toBe(400);
  });

  it("saves a link without metadata when the site refuses the request", async () => {
    const failureApp = new Hono<AppEnv>()
      .use("*", async (c, next) => {
        c.set("userId", "user_test");
        await next();
      })
      .route(
        "/api/links",
        createLinksRoutes(async () => new Response("error", { status: 403 })),
      );
    const result = await failureApp.request(
      "/api/links",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "https://example.com" }),
      },
      { ...bindings, DB: testDb.database, LINK_SAVE_LIMITER: allowSaves },
    );
    expect(result.status).toBe(201);
    expect(await result.json()).toMatchObject({
      title: "example.com",
      description: null,
      image: null,
    });
    const list = (await (await request("/api/links")).json()) as {
      items: unknown[];
    };
    expect(list.items).toHaveLength(1);
  });
});

describe("retry failed jobs", () => {
  it("only resets the caller's failed task and survives enqueue failure", async () => {
    const db = getDb(testDb.database);
    const [own, other] = await db
      .insert(links)
      .values([
        {
          userId: "user_test",
          url: "https://example.com/a",
          host: "example.com",
          title: "A",
        },
        {
          userId: "other",
          url: "https://example.com/b",
          host: "example.com",
          title: "B",
        },
      ])
      .returning();
    await db.insert(linkScrapes).values([
      {
        linkId: own.id,
        scrapeStatus: "failed",
        scrapeKey: "one",
        scrapeAttempts: 5,
        scrapeError: "request_failed:503",
      },
      { linkId: other.id, scrapeStatus: "failed", scrapeKey: "two" },
    ]);
    const bad = await request(`/api/links/${other.id}/retry/scrape`, {
      method: "POST",
    });
    expect(bad.status).toBe(404);
    const res = await app.request(
      `/api/links/${own.id}/retry/scrape`,
      { method: "POST" },
      {
        ...bindings,
        DB: testDb.database,
        LINK_SAVE_LIMITER: allowSaves,
        SCRAPE_QUEUE: {
          send: async () => {
            throw new Error("offline");
          },
        },
      },
    );
    expect(res.status).toBe(202);
    expect(
      await db
        .select()
        .from(linkScrapes)
        .where(eq(linkScrapes.linkId, own.id))
        .get(),
    ).toMatchObject({
      scrapeStatus: "pending",
      scrapeAttempts: 0,
      scrapeError: null,
    });
    expect(
      (await request(`/api/links/${own.id}/retry/scrape`, { method: "POST" }))
        .status,
    ).toBe(404);
  });
});

describe("retry enrichment", () => {
  it("sends an owned failed enrichment back to the queue", async () => {
    const db = getDb(testDb.database);
    const [link] = await db
      .insert(links)
      .values({
        userId: "user_test",
        url: "https://example.com/retry",
        title: "Example",
        host: "example.com",
      })
      .returning();
    await db
      .insert(linkEnrichments)
      .values({
        linkId: link.id,
        contentKey: "content",
        status: "failed",
        attempts: 5,
        lastError: "provider_error:3042",
      });
    const jobs: unknown[] = [];
    const res = await app.request(
      `/api/links/${link.id}/retry/enrichment`,
      { method: "POST" },
      {
        ...bindings,
        DB: testDb.database,
        LINK_SAVE_LIMITER: allowSaves,
        ENRICH_QUEUE: {
          send: async (job: unknown) => {
            jobs.push(job);
          },
        },
      },
    );
    expect(res.status).toBe(202);
    expect(jobs).toEqual([
      {
        kind: "enrichment",
        linkId: link.id,
        userId: "user_test",
        contentKey: "content",
      },
    ]);
    expect(
      await db
        .select()
        .from(linkEnrichments)
        .where(eq(linkEnrichments.linkId, link.id))
        .get(),
    ).toMatchObject({ status: "pending", attempts: 0, lastError: null });
  });
});
