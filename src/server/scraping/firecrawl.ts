import { z } from "zod";

// Bound the encoded JSON response, including metadata, before parsing it.
export const MAX_SCRAPE_RESPONSE_BYTES = 4 * 1024 * 1024;

const scrapeResponse = z.object({
  success: z.literal(true),
  data: z.object({
    markdown: z.string(),
    metadata: z
      .object({
        title: z.string().nullish(),
        description: z.string().nullish(),
        ogImage: z.string().nullish(),
        statusCode: z.number().optional(),
      })
      .passthrough()
      .optional(),
  }),
});

export class ScrapeError extends Error {
  constructor(
    readonly reason:
      | "request_failed"
      | "invalid_response"
      | "response_too_large"
      | "page_not_found"
      | "page_unavailable"
      | "configuration_error"
      | "unsafe_redirect"
      | "metadata_page_not_found"
      | "metadata_fetch_failed",
    readonly retryable: boolean,
    readonly status?: number,
    readonly retryAfterSeconds?: number,
  ) {
    super(`Scraping failed: ${reason}`);
  }
}

export async function scrapePage(
  url: string,
  apiKey: string,
  fetcher: typeof fetch = fetch,
) {
  let response: Response;
  try {
    response = await fetcher("https://api.firecrawl.dev/v2/scrape", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        url,
        formats: ["markdown"],
        onlyMainContent: true,
      }),
      signal: AbortSignal.timeout(60000),
    });
  } catch {
    throw new ScrapeError("request_failed", true);
  }
  if (!response.ok) {
    const retryAfter = response.headers.get("retry-after");
    let retryAfterSeconds: number | undefined;
    if (retryAfter && /^\d+$/.test(retryAfter))
      retryAfterSeconds = Number(retryAfter);
    else if (retryAfter) {
      const date = Date.parse(retryAfter);
      if (Number.isFinite(date))
        retryAfterSeconds = Math.max(0, Math.ceil((date - Date.now()) / 1000));
    }
    if (
      !Number.isSafeInteger(retryAfterSeconds) ||
      retryAfterSeconds! > 2592000
    )
      retryAfterSeconds = undefined;
    throw new ScrapeError(
      "request_failed",
      response.status === 408 ||
        response.status === 429 ||
        response.status >= 500,
      response.status,
      retryAfterSeconds,
    );
  }
  let body = "";
  let bytes = 0;
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  try {
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_SCRAPE_RESPONSE_BYTES)
          throw new ScrapeError("response_too_large", false);
        body += decoder.decode(value, { stream: true });
      }
      body += decoder.decode();
    }
  } catch (error) {
    if (error instanceof ScrapeError) throw error;
    throw new ScrapeError("request_failed", true);
  } finally {
    if (reader) await reader.cancel().catch(() => {});
  }
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new ScrapeError("invalid_response", true);
  }
  const parsed = scrapeResponse.safeParse(json);
  if (!parsed.success) throw new ScrapeError("invalid_response", true);
  if (
    parsed.data.data.metadata?.statusCode === 404 ||
    parsed.data.data.metadata?.statusCode === 410
  )
    throw new ScrapeError(
      "page_not_found",
      false,
      parsed.data.data.metadata?.statusCode,
    );
  const status = parsed.data.data.metadata?.statusCode;
  if (status && status >= 400)
    throw new ScrapeError(
      "page_unavailable",
      status === 408 || status === 429 || status >= 500,
      status,
    );
  return parsed.data.data;
}
