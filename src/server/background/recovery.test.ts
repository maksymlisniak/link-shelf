import { describe, expect, it, mock, spyOn } from "bun:test";
import { useTestDatabase } from "../../../test/database";
import { processScrape, recoverPendingScrapes } from "../scraping/service";
import type { R2Bucket } from "@cloudflare/workers-types";
import { recoverPendingEnrichments } from "../enrichment/dispatch";

const testDb = useTestDatabase();

describe("background recovery dispatch", () => {
  it("reschedules previously exhausted work in batches", async () => {
    const db = testDb.database;
    await db
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 101) INSERT INTO links(id,user_id,url,title,host,created_at) SELECT i,'u','https://example.com','Example','example.com',1 FROM n`,
      )
      .run();
    await db
      .prepare(
        "INSERT INTO link_scrapes(link_id,scrape_status,scrape_key,scrape_attempts,scrape_error) SELECT id,'failed','key-' || id,5,'request_failed:503' FROM links",
      )
      .run();
    const env = { DB: db, SCRAPE_QUEUE: { send: async () => {} } };
    await recoverPendingScrapes(env);
    const count = () =>
      db
        .prepare(
          "SELECT count(*) AS n FROM link_scrapes WHERE scrape_status = 'pending'",
        )
        .first<{ n: number }>();
    expect((await count())?.n).toBe(100);
    await recoverPendingScrapes(env);
    expect((await count())?.n).toBe(101);
  });
  it("reschedules previously exhausted temporary errors without changing permanent or ambiguous failures", async () => {
    const db = testDb.database;
    await db
      .prepare(
        "INSERT INTO links(id,user_id,url,title,host) VALUES (1,'u','https://example.com','1','example.com'),(2,'u','https://example.com','2','example.com'),(3,'u','https://example.com','3','example.com'),(4,'u','https://example.com','4','example.com')",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO link_scrapes(link_id,scrape_status,scrape_key,scrape_attempts,scrape_error) VALUES (1,'failed','a',5,'request_failed:503'), (2,'failed','b',5,'metadata_fetch_failed'), (3,'failed','c',5,'page_not_found:404')",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO link_enrichments(link_id,content_key,status,attempts,last_error) VALUES (1,'a','failed',5,'invalid_json'), (2,'b','failed',5,'provider_error:3039'), (3,'c','failed',5,NULL), (4,'d','failed',4,'invalid_json')",
      )
      .run();
    await recoverPendingScrapes({
      DB: db,
      SCRAPE_QUEUE: {
        send: async () => {
          throw new Error("must be delayed");
        },
      },
    });
    await recoverPendingEnrichments({
      DB: db,
      ENRICH_QUEUE: {
        send: async () => {
          throw new Error("must be delayed");
        },
      },
    });
    const scrape = await db
      .prepare(
        "SELECT link_id,scrape_status,scrape_retry_at FROM link_scrapes ORDER BY link_id",
      )
      .all<{
        link_id: number;
        scrape_status: string;
        scrape_retry_at: number | null;
      }>();
    const ai = await db
      .prepare(
        "SELECT link_id,status,retry_at FROM link_enrichments ORDER BY link_id",
      )
      .all<{ link_id: number; status: string; retry_at: number | null }>();
    expect(scrape.results.map((row) => row.scrape_status)).toEqual([
      "pending",
      "failed",
      "failed",
    ]);
    expect(ai.results.map((row) => row.status)).toEqual([
      "pending",
      "failed",
      "failed",
      "failed",
    ]);
    expect(scrape.results[0].scrape_retry_at).toBeGreaterThan(
      Math.floor(Date.now() / 1000),
    );
    expect(ai.results[0].retry_at).toBeGreaterThan(
      Math.floor(Date.now() / 1000),
    );
  });
  it("sets each dispatch deadline using the time of its own send", async () => {
    const db = testDb.database;
    await db
      .prepare(
        "INSERT INTO links(id,user_id,url,title,host) VALUES (1,'u','https://example.com','One','example.com'), (2,'u','https://example.com','Two','example.com')",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO link_scrapes(link_id,scrape_status,scrape_key) VALUES (1,'pending','one'),(2,'pending','two')",
      )
      .run();
    let time = Date.UTC(2030, 0, 1);
    const clock = spyOn(Date, "now").mockImplementation(() => time);
    try {
      await recoverPendingScrapes({
        DB: db,
        SCRAPE_QUEUE: {
          send: async () => {
            time += 16 * 60 * 1000;
          },
        },
      });
      const state = await db
        .prepare("SELECT recovery_next_at FROM link_scrapes WHERE link_id = 2")
        .first<{ recovery_next_at: number }>();
      expect(state?.recovery_next_at).toBe(
        Date.UTC(2030, 0, 1) / 1000 + 16 * 60 + 900,
      );
    } finally {
      clock.mockRestore();
    }
  });
  it("reaches later jobs without repeatedly dispatching the first 100", async () => {
    const db = testDb.database;
    await db
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 101) INSERT INTO links(id,user_id,url,title,host,created_at) SELECT i,'u','https://example.com','Example','example.com',1 FROM n`,
      )
      .run();
    await db
      .prepare(
        "INSERT INTO link_scrapes(link_id,scrape_status,scrape_key) SELECT id,'pending','key-' || id FROM links",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO link_enrichments(link_id,content_key) SELECT id,'content-' || id FROM links",
      )
      .run();
    const scrapes: number[] = [];
    const enrichments: number[] = [];
    const scrapeEnv = {
      DB: db,
      SCRAPE_QUEUE: {
        send: async (job: { linkId: number }) => {
          scrapes.push(job.linkId);
        },
      },
    };
    const enrichEnv = {
      DB: db,
      ENRICH_QUEUE: {
        send: async (job: { linkId: number }) => {
          enrichments.push(job.linkId);
        },
      },
    };
    await recoverPendingScrapes(scrapeEnv);
    await recoverPendingScrapes(scrapeEnv);
    await recoverPendingEnrichments(enrichEnv);
    await recoverPendingEnrichments(enrichEnv);
    expect(scrapes).toHaveLength(101);
    expect(new Set(scrapes).size).toBe(101);
    expect(enrichments).toHaveLength(101);
    expect(new Set(enrichments).size).toBe(101);
  }, 30000);

  it("reserves dispatch once across concurrent cron runs and retries after a lost send", async () => {
    const db = testDb.database;
    await db
      .prepare(
        "INSERT INTO links(id,user_id,url,title,host) VALUES (1,'u','https://example.com','Example','example.com')",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO link_scrapes(link_id,scrape_status,scrape_key) VALUES (1,'pending','job')",
      )
      .run();
    const send = mock(async () => {});
    const env = { DB: db, SCRAPE_QUEUE: { send } };
    await Promise.all([recoverPendingScrapes(env), recoverPendingScrapes(env)]);
    expect(send).toHaveBeenCalledTimes(1);
    await db
      .prepare("UPDATE link_scrapes SET recovery_next_at = 0 WHERE link_id = 1")
      .run();
    await recoverPendingScrapes(env);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it("retries an uncertain enrichment send only after its dispatch marker expires", async () => {
    const db = testDb.database;
    await db
      .prepare(
        "INSERT INTO links(id,user_id,url,title,host) VALUES (1,'u','https://example.com','Example','example.com')",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO link_enrichments(link_id,content_key) VALUES (1,'content')",
      )
      .run();
    let attempts = 0;
    const send = mock(async () => {
      if (++attempts === 1) throw new Error("unknown send outcome");
    });
    const env = { DB: db, ENRICH_QUEUE: { send } };
    const logs = spyOn(console, "error").mockImplementation(() => {});
    try {
      await Promise.all([
        recoverPendingEnrichments(env),
        recoverPendingEnrichments(env),
      ]);
      expect(send).toHaveBeenCalledTimes(1);
      await recoverPendingEnrichments(env);
      expect(send).toHaveBeenCalledTimes(1);
      await db
        .prepare(
          "UPDATE link_enrichments SET recovery_next_at = 0 WHERE link_id = 1",
        )
        .run();
      await recoverPendingEnrichments(env);
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      logs.mockRestore();
    }
  });

  it("backs off repeated dispatch when a job cannot be claimed", async () => {
    const db = testDb.database;
    await db
      .prepare(
        "INSERT INTO links(id,user_id,url,title,host) VALUES (1,'u','https://example.com','Example','example.com')",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO link_scrapes(link_id,scrape_status,scrape_key) VALUES (1,'pending','job')",
      )
      .run();
    await db
      .prepare(
        "CREATE TRIGGER reject_claim BEFORE UPDATE OF scrape_lease ON link_scrapes BEGIN SELECT RAISE(ABORT, 'claim unavailable'); END",
      )
      .run();
    const send = mock(async () => {});
    const env = { DB: db, SCRAPE_QUEUE: { send } };
    for (let i = 0; i < 5; i++) {
      await recoverPendingScrapes(env);
      await expect(
        processScrape(
          { linkId: 1, userId: "u", key: "job" },
          { DB: db, SCRAPE_CONTENT: {} as R2Bucket, FIRECRAWL_API_KEY: "test" },
        ),
      ).rejects.toThrow();
      if (i < 4)
        await db
          .prepare(
            "UPDATE link_scrapes SET recovery_next_at = 0 WHERE link_id = 1",
          )
          .run();
    }
    const state = await db
      .prepare(
        "SELECT recovery_attempts, recovery_next_at FROM link_scrapes WHERE link_id = 1",
      )
      .first<{ recovery_attempts: number; recovery_next_at: number }>();
    expect(state?.recovery_attempts).toBe(5);
    expect(state!.recovery_next_at).toBeGreaterThanOrEqual(
      Math.floor(Date.now() / 1000) + 21599,
    );
    await recoverPendingScrapes(env);
    expect(send).toHaveBeenCalledTimes(5);
  });
});
