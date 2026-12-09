import type { D1Database } from "@cloudflare/workers-types";
import { Parser } from "htmlparser2";
import { and, desc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import { getDb } from "../db/db";
import {
  links,
  linkScrapes,
  linkEnrichments,
  linkTags,
  tags,
  scrapeCleanup,
} from "../db/schema";
import { parsePublicUrl } from "./public-url";

const MAX_HTML_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 5;

export class LinkFetchError extends Error {
  constructor(
    message: string,
    readonly reason:
      | "fetch_failed"
      | "fetch_timeout"
      | "page_not_found"
      | "redirect_loop"
      | "invalid_redirect"
      | "too_many_redirects"
      | "redirect_url_too_long",
  ) {
    super(message);
  }
}

async function fetchPublicPage(
  start: URL,
  fetchPage: (url: string, init?: RequestInit) => Promise<Response>,
) {
  const signal = AbortSignal.timeout(10000);
  const visited = new Set<string>();
  let current = start;
  for (let redirects = 0; ; redirects++) {
    if (visited.has(current.href))
      throw new LinkFetchError(
        "This link has a redirect loop.",
        "redirect_loop",
      );
    visited.add(current.href);
    let response: Response;
    try {
      response = await fetchPage(current.href, {
        headers: { Accept: "text/html" },
        redirect: "manual",
        signal,
      });
    } catch {
      throw new LinkFetchError(
        "We couldn't reach this page. Please check the link and try again.",
        signal.aborted ? "fetch_timeout" : "fetch_failed",
      );
    }
    if (![301, 302, 303, 307, 308].includes(response.status))
      return { response, finalUrl: current };
    const location = response.headers.get("location");
    void response.body?.cancel().catch(() => {});
    if (!location)
      throw new LinkFetchError(
        "This page returned an invalid redirect.",
        "invalid_redirect",
      );
    if (redirects >= MAX_REDIRECTS)
      throw new LinkFetchError(
        "This link has too many redirects.",
        "too_many_redirects",
      );
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new LinkFetchError(
        "This page returned an invalid redirect.",
        "invalid_redirect",
      );
    }
    if (next.href.length > 2048)
      throw new LinkFetchError(
        "The redirect URL is too long.",
        "redirect_url_too_long",
      );
    current = parsePublicUrl(next.href);
  }
}

function webUrl(value: string, base?: string): URL {
  const url = new URL(value, base);
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password
  ) {
    throw new Error("URL must be an HTTP or HTTPS address without credentials");
  }
  return url;
}

async function readHtml(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let html = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_HTML_BYTES)
        throw new Error("Page exceeds the 1 MB size limit");
      html += decoder.decode(value, { stream: true });
    }
    return html + decoder.decode();
  } finally {
    await reader.cancel();
  }
}

function metadata(html: string) {
  const values = new Map<string, string>();
  let inTitle = false;
  let title = "";
  const parser = new Parser({
    onopentag(name, attributes) {
      if (name === "title") inTitle = true;
      if (name === "meta") {
        const key = (
          attributes.property ||
          attributes.name ||
          ""
        ).toLowerCase();
        const content = attributes.content?.trim();
        if (key && content && !values.has(key)) values.set(key, content);
      }
    },
    ontext(text) {
      if (inTitle) title += text;
    },
    onclosetag(name) {
      if (name === "title") inTitle = false;
    },
  });
  parser.end(html);
  return {
    title:
      values.get("og:title") || values.get("twitter:title") || title.trim(),
    description:
      values.get("og:description") ||
      values.get("twitter:description") ||
      values.get("description") ||
      null,
    image: values.get("og:image") || values.get("twitter:image") || null,
  };
}

export function createLinksService(
  database: D1Database,
  userId: string,
  fetchPage: (url: string, init?: RequestInit) => Promise<Response> = fetch,
) {
  return {
    async exportBookmarks() {
      return getDb(database)
        .select({
          url: links.url,
          title: links.title,
          createdAt: links.createdAt,
        })
        .from(links)
        .where(eq(links.userId, userId))
        .orderBy(desc(links.createdAt), desc(links.id))
        .limit(10001);
    },
    async save(url: string, scrapeKey?: string) {
      const requestedUrl = parsePublicUrl(url);
      const { response, finalUrl } = await fetchPublicPage(
        requestedUrl,
        fetchPage,
      );
      if (response.status === 404 || response.status === 410) {
        await response.body?.cancel().catch(() => {});
        throw new LinkFetchError(
          "This page could not be found. Please check the link.",
          "page_not_found",
        );
      }
      const contentType = response.headers.get("content-type") || "";
      let data: ReturnType<typeof metadata> = {
        title: "",
        description: null,
        image: null,
      };
      if (
        response.ok &&
        /^\s*(text\/html|application\/xhtml\+xml)(\s*;|\s*$)/i.test(contentType)
      ) {
        try {
          data = metadata(await readHtml(response));
        } catch {
          // Keep the link even when metadata cannot be read.
        }
      } else {
        await response.body?.cancel().catch(() => {});
      }
      let image: string | null = null;
      if (data.image) {
        try {
          image = webUrl(data.image, finalUrl.href).href;
        } catch {
          /* Ignore invalid image URLs. */
        }
      }
      const db = getDb(database);
      // D1 executes a batch on one connection in a single transaction.
      const [[saved]] = await db.batch([
        db
          .insert(links)
          .values({
            userId,
            url: finalUrl.href,
            host: finalUrl.host,
            title: data.title || finalUrl.host,
            description: data.description,
            image,
          })
          .returning(),
        db.insert(linkScrapes).values({
          linkId: sql`last_insert_rowid()`,
          scrapeKey: scrapeKey ?? null,
          scrapeStatus: scrapeKey ? "pending" : "not_requested",
        }),
      ]);
      return {
        ...saved,
        scrapeStatus: scrapeKey ? "pending" : "not_requested",
        scrapeKey: scrapeKey ?? null,
      };
    },
    async list(page: number, limit: number, search = "") {
      const rows = await getDb(database)
        .select({
          ...getTableColumns(links),
          scrapeStatus: linkScrapes.scrapeStatus,
          scrapedAt: linkScrapes.scrapedAt,
          aiSummary: linkEnrichments.summary,
          aiKeyPoints: linkEnrichments.keyPoints,
          readingMinutes: linkEnrichments.readingMinutes,
          enrichmentStatus: linkEnrichments.status,
        })
        .from(links)
        .leftJoin(linkScrapes, eq(linkScrapes.linkId, links.id))
        .leftJoin(linkEnrichments, eq(linkEnrichments.linkId, links.id))
        .where(
          and(
            eq(links.userId, userId),
            search
              ? sql`${links.id} IN (SELECT rowid FROM link_search WHERE link_search MATCH ${
                  search
                    .match(/[\p{L}\p{N}]+/gu)
                    ?.map((word) => `"${word}"*`)
                    .join(" AND ") || '""'
                })`
              : undefined,
          ),
        )
        .orderBy(desc(links.createdAt), desc(links.id))
        .limit(limit + 1)
        .offset((page - 1) * limit);
      const visibleRows = rows.slice(0, limit);
      const userTags = visibleRows.length
        ? await getDb(database)
            .select({ linkId: linkTags.linkId, name: tags.name })
            .from(linkTags)
            .innerJoin(tags, eq(tags.id, linkTags.tagId))
            .where(
              and(
                eq(tags.userId, userId),
                inArray(
                  linkTags.linkId,
                  visibleRows.map((row) => row.id),
                ),
              ),
            )
        : [];
      return {
        items: visibleRows.map((row) => ({
          ...row,
          enrichmentStatus:
            row.enrichmentStatus ??
            (row.scrapeStatus === "complete" ? "pending" : null),
          tags: userTags
            .filter((tag) => tag.linkId === row.id)
            .map((tag) => tag.name),
        })),
        page,
        limit,
        hasMore: rows.length > limit,
      };
    },
    async delete(id: number) {
      const db = getDb(database);
      const condition = and(eq(links.id, id), eq(links.userId, userId));
      // The cleanup record and deletion must commit together.
      const [, deleted] = await db.batch([
        db
          .insert(scrapeCleanup)
          .select(
            db
              .select({
                key: linkScrapes.scrapeContentKey,
                notBefore: sql<number>`unixepoch()`.as("not_before"),
              })
              .from(links)
              .innerJoin(linkScrapes, eq(linkScrapes.linkId, links.id))
              .where(
                and(
                  condition,
                  sql`${linkScrapes.scrapeContentKey} IS NOT NULL`,
                ),
              ),
          )
          .onConflictDoUpdate({
            target: scrapeCleanup.key,
            set: { notBefore: sql`unixepoch()` },
          }),
        db.delete(links).where(condition).returning({ id: links.id }),
      ]);
      return deleted.length > 0;
    },
  };
}
