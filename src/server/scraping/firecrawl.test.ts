import { describe, expect, it } from "bun:test";
import { scrapePage, ScrapeError } from "./firecrawl";

describe("Firecrawl adapter", () => {
  it("requests markdown and returns page metadata", async () => {
    const fetcher: typeof fetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        expect(String(input)).toBe("https://api.firecrawl.dev/v2/scrape");
        expect(new Headers(init?.headers).get("authorization")).toBe(
          "Bearer test-key",
        );
        expect(JSON.parse(String(init?.body))).toMatchObject({
          url: "https://example.com",
          formats: ["markdown"],
        });
        return Response.json({
          success: true,
          data: {
            markdown: "# Example",
            metadata: { title: "Example", statusCode: 200 },
          },
        });
      },
      { preconnect: fetch.preconnect },
    );
    expect(
      await scrapePage("https://example.com", "test-key", fetcher),
    ).toMatchObject({ markdown: "# Example", metadata: { title: "Example" } });
  });

  it("classifies rate limits and invalid responses without exposing secrets", async () => {
    const respond = (response: Response) =>
      Object.assign(async () => response, { preconnect: fetch.preconnect });
    try {
      await scrapePage(
        "https://example.com",
        "secret-key",
        respond(new Response(null, { status: 429 })),
      );
      throw new Error("expected failure");
    } catch (error) {
      expect(error).toBeInstanceOf(ScrapeError);
      expect(error).toMatchObject({
        reason: "request_failed",
        retryable: true,
      });
      expect(String(error)).not.toContain("secret-key");
    }
    await expect(
      scrapePage(
        "https://example.com",
        "secret-key",
        respond(Response.json({ success: true, data: {} })),
      ),
    ).rejects.toMatchObject({ reason: "invalid_response", retryable: true });
  });
  it("reads Retry-After without exposing response bodies", async () => {
    const fetcher = Object.assign(
      async () =>
        new Response("secret", {
          status: 429,
          headers: { "Retry-After": "900" },
        }),
      { preconnect: fetch.preconnect },
    );
    await expect(
      scrapePage("https://example.com", "key", fetcher),
    ).rejects.toMatchObject({
      status: 429,
      retryAfterSeconds: 900,
      retryable: true,
    });
  });
  it("retries temporary target-page errors even when the API response is successful", async () => {
    const respond = (statusCode: number) =>
      Object.assign(
        async () =>
          Response.json({
            success: true,
            data: { markdown: "Error page", metadata: { statusCode } },
          }),
        { preconnect: fetch.preconnect },
      );
    for (const status of [408, 429, 500, 503]) {
      await expect(
        scrapePage("https://example.com", "test", respond(status)),
      ).rejects.toMatchObject({ reason: "page_unavailable", retryable: true });
    }
    await expect(
      scrapePage("https://example.com", "test", respond(403)),
    ).rejects.toMatchObject({ reason: "page_unavailable", retryable: false });
  });
});
