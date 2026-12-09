import { describe, expect, it } from "bun:test";
import {
  MAX_SCRAPE_RESPONSE_BYTES,
  scrapePage,
  ScrapeError,
} from "./firecrawl";

describe("Firecrawl adapter", () => {
  it("rejects an oversized streamed response even without a content length", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(MAX_SCRAPE_RESPONSE_BYTES + 1));
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetcher = Object.assign(async () => new Response(body), {
      preconnect: fetch.preconnect,
    });
    await expect(
      scrapePage("https://example.com", "test", fetcher),
    ).rejects.toMatchObject({
      reason: "response_too_large",
      retryable: false,
    });
    expect(cancelled).toBe(true);
  });
  it("counts multiple chunks and retries an interrupted stream", async () => {
    const fetcher = (body: ReadableStream<Uint8Array>) =>
      Object.assign(async () => new Response(body), {
        preconnect: fetch.preconnect,
      });
    let index = 0;
    const oversized = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(
          new Uint8Array(index++ === 0 ? MAX_SCRAPE_RESPONSE_BYTES : 1),
        );
      },
    });
    await expect(
      scrapePage("https://example.com", "test", fetcher(oversized)),
    ).rejects.toMatchObject({ reason: "response_too_large", retryable: false });
    const interrupted = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("disconnected"));
      },
    });
    await expect(
      scrapePage("https://example.com", "test", fetcher(interrupted)),
    ).rejects.toMatchObject({ reason: "request_failed", retryable: true });
  });
  it("accepts a valid response exactly at the byte limit", async () => {
    const empty = JSON.stringify({ success: true, data: { markdown: "" } });
    const payload = JSON.stringify({
      success: true,
      data: { markdown: "x".repeat(MAX_SCRAPE_RESPONSE_BYTES - empty.length) },
    });
    expect(new TextEncoder().encode(payload).byteLength).toBe(
      MAX_SCRAPE_RESPONSE_BYTES,
    );
    const fetcher = Object.assign(async () => new Response(payload), {
      preconnect: fetch.preconnect,
    });
    expect(
      (await scrapePage("https://example.com", "test", fetcher)).markdown
        .length,
    ).toBe(MAX_SCRAPE_RESPONSE_BYTES - empty.length);
  });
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
