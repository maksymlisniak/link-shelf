import { describe, expect, it } from "bun:test";
import { fetchLinkMetadata } from "./metadata";

const mockFetch = (
  fn: (url: string, init?: RequestInit) => Promise<Response>,
) => Object.assign(fn, { preconnect: fetch.preconnect }) as typeof fetch;
const htmlResponse = (html: string) =>
  new Response(html, { headers: { "content-type": "text/html" } });
describe("background metadata extraction", () => {
  it("validates redirects, keeps one timeout, and extracts relative metadata", async () => {
    const calls: string[] = [],
      signals: (AbortSignal | null | undefined)[] = [];
    const result = await fetchLinkMetadata(
      "https://example.com/start",
      mockFetch(async (url, init) => {
        calls.push(url);
        signals.push(init?.signal);
        expect(init?.redirect).toBe("manual");
        return calls.length === 1
          ? new Response(null, { status: 302, headers: { location: "/final" } })
          : htmlResponse(
              '<title>Fallback</title><meta property="og:title" content="A &amp; B"><meta property="og:image" content="/cover.png">',
            );
      }),
    );
    expect(result).toMatchObject({
      finalUrl: "https://example.com/final",
      title: "A & B",
      image: "https://example.com/cover.png",
    });
    expect(calls).toEqual([
      "https://example.com/start",
      "https://example.com/final",
    ]);
    expect(signals[0]).toBe(signals[1]);
  });
  it("rejects unsafe, cyclic, missing and excessive redirects", async () => {
    for (const location of [
      "http://127.0.0.1/",
      "http://[::1]/",
      "file:///etc/passwd",
      "/start",
      "http://[",
    ]) {
      let calls = 0;
      await expect(
        fetchLinkMetadata(
          "https://example.com/start",
          mockFetch(async () => {
            calls++;
            return new Response(null, { status: 302, headers: { location } });
          }),
        ),
      ).rejects.toThrow();
      expect(calls).toBe(1);
    }
    await expect(
      fetchLinkMetadata(
        "https://example.com/start",
        mockFetch(async () => new Response(null, { status: 302 })),
      ),
    ).rejects.toThrow("invalid redirect");
    let hops = 0;
    await expect(
      fetchLinkMetadata(
        "https://example.com/start",
        mockFetch(
          async () =>
            new Response(null, {
              status: 302,
              headers: { location: `/hop${++hops}` },
            }),
        ),
      ),
    ).rejects.toThrow("too many redirects");
    expect(hops).toBe(6);
  });
  it("handles non-HTML, oversized HTML, and missing pages", async () => {
    const plain = await fetchLinkMetadata(
      "https://example.com",
      mockFetch(
        async () =>
          new Response("image", { headers: { "content-type": "image/png" } }),
      ),
    );
    expect(plain).toMatchObject({ title: "", description: null, image: null });
    const large = await fetchLinkMetadata(
      "https://example.com",
      mockFetch(async () => htmlResponse("x".repeat(1024 * 1024 + 1))),
    );
    expect(large).toMatchObject({ title: "", description: null });
    await expect(
      fetchLinkMetadata(
        "https://example.com",
        mockFetch(async () => new Response(null, { status: 404 })),
      ),
    ).rejects.toMatchObject({ reason: "page_not_found" });
  });
});
