import { z } from "zod";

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
      | "page_not_found"
      | "page_unavailable",
    readonly retryable: boolean,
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
  if (!response.ok)
    throw new ScrapeError(
      "request_failed",
      response.status === 408 ||
        response.status === 429 ||
        response.status >= 500,
    );
  const parsed = scrapeResponse.safeParse(
    await response.json().catch(() => null),
  );
  if (!parsed.success) throw new ScrapeError("invalid_response", false);
  if (
    parsed.data.data.metadata?.statusCode === 404 ||
    parsed.data.data.metadata?.statusCode === 410
  )
    throw new ScrapeError("page_not_found", false);
  const status = parsed.data.data.metadata?.statusCode;
  if (status && status >= 400)
    throw new ScrapeError(
      "page_unavailable",
      status === 408 || status === 429 || status >= 500,
    );
  return parsed.data.data;
}
