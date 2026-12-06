import { useTestDatabase } from "../../../test/database";
import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { getDb } from "../db/db";
import { links } from "../db/schema";
import { createLinksService } from "./service";

const testDb = useTestDatabase();

const htmlResponse = (html: string) => new Response(html, {
  headers: { "content-type": "text/html; charset=utf-8" },
});
const fetchResponse = (response: Response) => async () => response;

describe("links service", () => {
  it("saves the address without metadata when a site blocks the request", async () => {
    const calls: string[] = [];
    const service = createLinksService(testDb.database, async (url) => {
      calls.push(url);
      return new Response("Forbidden", { status: 403 });
    });
    const saved = await service.save("https://www.npmjs.com/package/concurrently");
    expect(calls).toEqual(["https://www.npmjs.com/package/concurrently"]);
    expect(saved).toMatchObject({ url: calls[0], host: "www.npmjs.com", title: "www.npmjs.com", description: null, image: null });
    expect(await getDb(testDb.database).select().from(links)).toHaveLength(1);
  });

  it("reports a friendly error on network failures", async () => {
    const service = createLinksService(testDb.database, async () => { throw new Error("network error"); });
    await expect(service.save("https://example.org/"))
      .rejects.toThrow("We couldn't reach this page. Please check the link and try again.");
  });

  it("extracts Open Graph metadata and persists the link", async () => {
    const service = createLinksService(testDb.database, fetchResponse(htmlResponse(`
      <title>Fallback</title><meta name="description" content="Fallback description">
      <meta property="og:title" content="A &amp; B">
      <meta property="og:description" content="An article">
      <meta property="og:image" content="/image.png">
    `)));
    const saved = await service.save("https://example.com/article");
    expect(saved).toMatchObject({
      url: "https://example.com/article", host: "example.com", title: "A & B",
      description: "An article", image: "https://example.com/image.png",
    });
    expect(saved.id).toBeGreaterThan(0);
    expect(saved.createdAt).toBeInstanceOf(Date);
    const stored = await getDb(testDb.database).select().from(links).where(eq(links.id, saved.id)).get();
    expect(stored).toEqual(saved);
  });

  it("uses HTML metadata and defaults when optional metadata is missing", async () => {
    const service = createLinksService(testDb.database, fetchResponse(htmlResponse('<title> Page title </title><meta name="description" content="Summary">')));
    const saved = await service.save("https://example.org");
    expect(saved).toMatchObject({ title: "Page title", description: "Summary", image: null, host: "example.org" });
  });

  it("uses the host when a page has no title and ignores invalid images", async () => {
    const service = createLinksService(testDb.database, fetchResponse(htmlResponse('<meta property="og:image" content="javascript:alert(1)">')));
    const saved = await service.save("https://example.org/");
    expect(saved).toMatchObject({ title: "example.org", description: null, image: null });
  });

  it("does not save missing or invalid links", async () => {
    for (const status of [404, 410]) {
      const service = createLinksService(testDb.database, fetchResponse(new Response("missing", { status })));
      await expect(service.save("https://example.org/")).rejects.toThrow("This page could not be found");
      await expect(service.save("file:///etc/passwd")).rejects.toThrow();
    }
    expect(await getDb(testDb.database).select().from(links)).toHaveLength(0);
  });

  it("saves links when the response is not HTML or metadata exceeds the size limit", async () => {
    const nonHtml = createLinksService(testDb.database, fetchResponse(new Response("image", { headers: { "content-type": "image/png" } })));
    expect(await nonHtml.save("https://example.org/image")).toMatchObject({ title: "example.org", image: null });
    const largePage = createLinksService(testDb.database, fetchResponse(htmlResponse("x".repeat(1024 * 1024 + 1))));
    expect(await largePage.save("https://example.org/large")).toMatchObject({ title: "example.org", description: null });
  });
});
