import { describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";

const migration = readFileSync(new URL("./migrations/0003_spicy_jasper_sitwell.sql", import.meta.url), "utf8")
  .split("--> statement-breakpoint").map((statement) => statement.trim()).filter(Boolean);

function databaseWithLink(userId: string | null) {
  const db = new Database(":memory:");
  db.run("CREATE TABLE links (id INTEGER PRIMARY KEY, user_id TEXT, url TEXT NOT NULL, title TEXT NOT NULL, host TEXT NOT NULL, description TEXT, image TEXT, created_at INTEGER NOT NULL)");
  db.run("INSERT INTO links VALUES (1, ?, 'https://example.com', 'Example', 'example.com', NULL, NULL, 123)", [userId]);
  return db;
}

describe("links owner migration", () => {
  it("preserves links and enforces an owner", () => {
    const db = databaseWithLink("user_test");
    try {
      db.transaction(() => migration.forEach((statement) => db.run(statement)))();
      expect(db.query("SELECT user_id, url, created_at FROM links").get()).toEqual({ user_id: "user_test", url: "https://example.com", created_at: 123 });
      expect(() => db.run("INSERT INTO links (user_id, url, title, host, created_at) VALUES (NULL, 'https://example.com', 'Example', 'example.com', 123)")).toThrow();
    } finally { db.close(); }
  });

  it("fails without deleting links when an owner is missing", () => {
    const db = databaseWithLink(null);
    try {
      expect(() => db.transaction(() => migration.forEach((statement) => db.run(statement)))()).toThrow();
      expect(db.query("SELECT user_id, url FROM links").get()).toEqual({ user_id: null, url: "https://example.com" });
    } finally { db.close(); }
  });
});
