import { useTestDatabase } from "../../../test/database";
import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { getDb } from "../db/db";
import { links } from "../db/schema";
import { createLinksService } from "./service";

const testDb = useTestDatabase();

const htmlResponse = (html: string) =>
  new Response(html, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
const fetchResponse = (response: Response) => async () => response;

describe("links service", () => {
  it("rolls back the link if its scrape state cannot be created", async () => {
    await testDb.database
      .prepare(
        "CREATE TRIGGER reject_scrape BEFORE INSERT ON link_scrapes BEGIN SELECT RAISE(ABORT, 'scrape unavailable'); END",
      )
      .run();
    const service = createLinksService(
      testDb.database,
      "user_test",
      fetchResponse(htmlResponse("<title>Example</title>")),
    );
    await expect(service.save("https://example.com", "job")).rejects.toThrow();
    expect(await getDb(testDb.database).select().from(links)).toHaveLength(0);
  });

  it("queues cleanup only when the owner deletes a link", async () => {
    const alice = createLinksService(testDb.database, "alice", async () =>
      htmlResponse("ok"),
    );
    const bob = createLinksService(testDb.database, "bob");
    const saved = await alice.save("https://example.com", "job");
    await testDb.database
      .prepare(
        "UPDATE link_scrapes SET scrape_content_key = ? WHERE link_id = ?",
      )
      .bind("content-key", saved.id)
      .run();
    expect(await bob.delete(saved.id)).toBe(false);
    expect(
      await testDb.database.prepare("SELECT * FROM scrape_cleanup").all(),
    ).toMatchObject({ results: [] });
    expect(await alice.delete(saved.id)).toBe(true);
    expect(
      await testDb.database.prepare("SELECT key FROM scrape_cleanup").first(),
    ).toEqual({ key: "content-key" });
    expect(await alice.delete(saved.id)).toBe(false);
  });

  it("rolls back cleanup when deletion fails", async () => {
    const service = createLinksService(testDb.database, "alice", async () =>
      htmlResponse("ok"),
    );
    const saved = await service.save("https://example.com", "job");
    await testDb.database
      .prepare(
        "UPDATE link_scrapes SET scrape_content_key = ? WHERE link_id = ?",
      )
      .bind("content-key", saved.id)
      .run();
    await testDb.database
      .prepare(
        "CREATE TRIGGER reject_delete BEFORE DELETE ON links BEGIN SELECT RAISE(ABORT, 'delete unavailable'); END",
      )
      .run();
    await expect(service.delete(saved.id)).rejects.toThrow();
    expect(
      await testDb.database
        .prepare("SELECT id FROM links WHERE id = ?")
        .bind(saved.id)
        .first(),
    ).toBeTruthy();
    expect(
      await testDb.database.prepare("SELECT * FROM scrape_cleanup").all(),
    ).toMatchObject({ results: [] });
  });

  it("validates each redirect and uses one timeout for the chain", async () => {
    const calls: string[] = [];
    const signals: (AbortSignal | null | undefined)[] = [];
    const service = createLinksService(
      testDb.database,
      "user_test",
      async (url, init) => {
        calls.push(url);
        signals.push(init?.signal);
        expect(init?.redirect).toBe("manual");
        return calls.length === 1
          ? new Response(null, { status: 302, headers: { location: "/final" } })
          : htmlResponse(
              '<title>Final</title><meta property="og:image" content="/cover.png">',
            );
      },
    );
    expect(await service.save("https://example.com/start")).toMatchObject({
      url: "https://example.com/final",
      image: "https://example.com/cover.png",
    });
    expect(calls).toEqual([
      "https://example.com/start",
      "https://example.com/final",
    ]);
    expect(signals[0]).toBe(signals[1]);
  });

  it("rejects unsafe, cyclic, missing and excessive redirects without saving", async () => {
    for (const location of [
      "http://127.0.0.1/",
      "http://[::1]/",
      "file:///etc/passwd",
      "/start",
      "http://[",
    ]) {
      let calls = 0;
      const service = createLinksService(
        testDb.database,
        "user_test",
        async () => {
          calls++;
          return new Response(null, { status: 302, headers: { location } });
        },
      );
      await expect(service.save("https://example.com/start")).rejects.toThrow();
      expect(calls).toBe(1);
    }
    const missing = createLinksService(
      testDb.database,
      "user_test",
      async () => new Response(null, { status: 302 }),
    );
    await expect(missing.save("https://example.com/start")).rejects.toThrow(
      "invalid redirect",
    );
    let count = 0;
    const excessive = createLinksService(
      testDb.database,
      "user_test",
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: `/hop${++count}` },
        }),
    );
    await expect(excessive.save("https://example.com/start")).rejects.toThrow(
      "too many redirects",
    );
    expect(count).toBe(6);
    expect(await getDb(testDb.database).select().from(links)).toHaveLength(0);
  });
  it("rejects local and special-purpose addresses before fetching", async () => {
    let calls = 0;
    const service = createLinksService(
      testDb.database,
      "user_test",
      async () => {
        calls++;
        return new Response("ok");
      },
    );
    for (const url of [
      "http://localhost",
      "http://api.localhost.",
      "http://router.local",
      "http://intranet",
      "http://127.0.0.1",
      "http://2130706433",
      "http://0x7f000001",
      "http://10.0.0.1",
      "http://169.254.169.254",
      "http://100.64.0.1",
      "http://192.0.2.1",
      "http://224.0.0.1",
      "http://[::1]",
      "http://[fc00::1]",
      "http://[fe80::1]",
      "http://[::ffff:127.0.0.1]",
      "https://user:pass@example.com",
    ]) {
      await expect(service.save(url)).rejects.toThrow();
    }
    expect(calls).toBe(0);
    expect(await getDb(testDb.database).select().from(links)).toHaveLength(0);
    for (const url of [
      "https://example.com",
      "https://8.8.8.8",
      "https://[2606:4700:4700::1111]",
    ])
      await service.save(url);
    expect(calls).toBe(3);
  });
  it("keeps links isolated between users", async () => {
    const fetchPage = async () =>
      new Response("<title>Private</title>", {
        headers: { "content-type": "text/html" },
      });
    const alice = createLinksService(testDb.database, "alice", fetchPage);
    const bob = createLinksService(testDb.database, "bob", fetchPage);
    const saved = await alice.save("https://example.com/private");
    expect((await alice.list(1, 20)).items.map((link) => link.id)).toContain(
      saved.id,
    );
    expect((await bob.list(1, 20)).items).toHaveLength(0);
    expect(await bob.delete(saved.id)).toBe(false);
    expect((await alice.list(1, 20)).items).toHaveLength(1);
  });
  it("saves the address without metadata when a site blocks the request", async () => {
    const calls: string[] = [];
    const service = createLinksService(
      testDb.database,
      "user_test",
      async (url) => {
        calls.push(url);
        return new Response("Forbidden", { status: 403 });
      },
    );
    const saved = await service.save(
      "https://www.npmjs.com/package/concurrently",
    );
    expect(calls).toEqual(["https://www.npmjs.com/package/concurrently"]);
    expect(saved).toMatchObject({
      url: calls[0],
      host: "www.npmjs.com",
      title: "www.npmjs.com",
      description: null,
      image: null,
    });
    expect(await getDb(testDb.database).select().from(links)).toHaveLength(1);
  });

  it("reports a friendly error on network failures", async () => {
    const service = createLinksService(
      testDb.database,
      "user_test",
      async () => {
        throw new Error("network error");
      },
    );
    await expect(service.save("https://example.org/")).rejects.toThrow(
      "We couldn't reach this page. Please check the link and try again.",
    );
  });

  it("extracts Open Graph metadata and persists the link", async () => {
    const service = createLinksService(
      testDb.database,
      "user_test",
      fetchResponse(
        htmlResponse(`
      <title>Fallback</title><meta name="description" content="Fallback description">
      <meta property="og:title" content="A &amp; B">
      <meta property="og:description" content="An article">
      <meta property="og:image" content="/image.png">
    `),
      ),
    );
    const saved = await service.save("https://example.com/article");
    expect(saved).toMatchObject({
      url: "https://example.com/article",
      host: "example.com",
      title: "A & B",
      description: "An article",
      image: "https://example.com/image.png",
    });
    expect(saved.id).toBeGreaterThan(0);
    expect(saved.createdAt).toBeInstanceOf(Date);
    const stored = await getDb(testDb.database)
      .select()
      .from(links)
      .where(eq(links.id, saved.id))
      .get();
    const { scrapeStatus, scrapeKey, ...link } = saved;
    expect(stored).toEqual(link);
    expect(scrapeStatus).toBe("not_requested");
    expect(scrapeKey).toBeNull();
  });

  it("uses HTML metadata and defaults when optional metadata is missing", async () => {
    const service = createLinksService(
      testDb.database,
      "user_test",
      fetchResponse(
        htmlResponse(
          '<title> Page title </title><meta name="description" content="Summary">',
        ),
      ),
    );
    const saved = await service.save("https://example.org");
    expect(saved).toMatchObject({
      title: "Page title",
      description: "Summary",
      image: null,
      host: "example.org",
    });
  });

  it("uses the host when a page has no title and ignores invalid images", async () => {
    const service = createLinksService(
      testDb.database,
      "user_test",
      fetchResponse(
        htmlResponse(
          '<meta property="og:image" content="javascript:alert(1)">',
        ),
      ),
    );
    const saved = await service.save("https://example.org/");
    expect(saved).toMatchObject({
      title: "example.org",
      description: null,
      image: null,
    });
  });

  it("does not save missing or invalid links", async () => {
    for (const status of [404, 410]) {
      const service = createLinksService(
        testDb.database,
        "user_test",
        fetchResponse(new Response("missing", { status })),
      );
      await expect(service.save("https://example.org/")).rejects.toThrow(
        "This page could not be found",
      );
      await expect(service.save("file:///etc/passwd")).rejects.toThrow();
    }
    expect(await getDb(testDb.database).select().from(links)).toHaveLength(0);
  });

  it("saves links when the response is not HTML or metadata exceeds the size limit", async () => {
    const nonHtml = createLinksService(
      testDb.database,
      "user_test",
      fetchResponse(
        new Response("image", { headers: { "content-type": "image/png" } }),
      ),
    );
    expect(await nonHtml.save("https://example.org/image")).toMatchObject({
      title: "example.org",
      image: null,
    });
    const largePage = createLinksService(
      testDb.database,
      "user_test",
      fetchResponse(htmlResponse("x".repeat(1024 * 1024 + 1))),
    );
    expect(await largePage.save("https://example.org/large")).toMatchObject({
      title: "example.org",
      description: null,
    });
  });
});
