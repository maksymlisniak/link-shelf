import { describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";

const migration = readFileSync(
  new URL("./migrations/0003_spicy_jasper_sitwell.sql", import.meta.url),
  "utf8",
)
  .split("--> statement-breakpoint")
  .map((statement) => statement.trim())
  .filter(Boolean);

function databaseWithLink(userId: string | null) {
  const db = new Database(":memory:");
  db.run(
    "CREATE TABLE links (id INTEGER PRIMARY KEY, user_id TEXT, url TEXT NOT NULL, title TEXT NOT NULL, host TEXT NOT NULL, description TEXT, image TEXT, created_at INTEGER NOT NULL)",
  );
  db.run(
    "INSERT INTO links VALUES (1, ?, 'https://example.com', 'Example', 'example.com', NULL, NULL, 123)",
    [userId],
  );
  return db;
}

describe("links owner migration", () => {
  it("preserves links and enforces an owner", () => {
    const db = databaseWithLink("user_test");
    try {
      db.transaction(() =>
        migration.forEach((statement) => db.run(statement)),
      )();
      expect(
        db.query("SELECT user_id, url, created_at FROM links").get(),
      ).toEqual({
        user_id: "user_test",
        url: "https://example.com",
        created_at: 123,
      });
      expect(() =>
        db.run(
          "INSERT INTO links (user_id, url, title, host, created_at) VALUES (NULL, 'https://example.com', 'Example', 'example.com', 123)",
        ),
      ).toThrow();
    } finally {
      db.close();
    }
  });

  it("fails without deleting links when an owner is missing", () => {
    const db = databaseWithLink(null);
    try {
      expect(() =>
        db.transaction(() =>
          migration.forEach((statement) => db.run(statement)),
        )(),
      ).toThrow();
      expect(db.query("SELECT user_id, url FROM links").get()).toEqual({
        user_id: null,
        url: "https://example.com",
      });
    } finally {
      db.close();
    }
  });
});

describe("scrape separation migration", () => {
  it("moves all scrape state without changing links or content references", () => {
    const db = new Database(":memory:");
    try {
      db.run("PRAGMA foreign_keys = ON");
      db.run(
        "CREATE TABLE links (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL, host TEXT NOT NULL, scrape_status TEXT NOT NULL DEFAULT 'not_requested', scrape_key TEXT, scrape_attempts INTEGER NOT NULL DEFAULT 0, scrape_retry_at INTEGER, scrape_lease TEXT, scrape_lease_until INTEGER, scrape_content_key TEXT, scraped_at INTEGER)",
      );
      db.run(
        "INSERT INTO links VALUES (1, 'user_a', 'https://example.com', 'Example', 'example.com', 'pending', 'job', 2, 123, 'lease', 456, 'content/key', 789)",
      );
      db.run(
        "INSERT INTO links (id, user_id, url, title, host) VALUES (2, 'user_b', 'https://example.org', 'Other', 'example.org')",
      );
      const steps = readFileSync(
        new URL("./migrations/0008_bitter_starhawk.sql", import.meta.url),
        "utf8",
      )
        .split("--> statement-breakpoint")
        .map((step) => step.trim())
        .filter(Boolean);
      db.transaction(() => steps.forEach((step) => db.run(step)))();
      expect(
        db.query("SELECT * FROM link_scrapes WHERE link_id = 1").get(),
      ).toEqual({
        link_id: 1,
        scrape_status: "pending",
        scrape_key: "job",
        scrape_attempts: 2,
        scrape_retry_at: 123,
        scrape_lease: "lease",
        scrape_lease_until: 456,
        scrape_content_key: "content/key",
        scraped_at: 789,
      });
      expect(
        db
          .query("SELECT id, user_id, url, title FROM links WHERE id = 1")
          .get(),
      ).toEqual({
        id: 1,
        user_id: "user_a",
        url: "https://example.com",
        title: "Example",
      });
      expect(
        db
          .query("SELECT scrape_status FROM link_scrapes WHERE link_id = 2")
          .get(),
      ).toEqual({ scrape_status: "not_requested" });
      db.run("DELETE FROM links WHERE id = 1");
      expect(
        db.query("SELECT * FROM link_scrapes WHERE link_id = 1").get(),
      ).toBeNull();
    } finally {
      db.close();
    }
  });
});
