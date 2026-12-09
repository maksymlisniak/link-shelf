import { useTestDatabase } from "../../../test/database";
import { describe, expect, it, spyOn } from "bun:test";
import { eq } from "drizzle-orm";
import { getDb } from "../db/db";
import { links } from "../db/schema";
import { createLinksService } from "./service";

const testDb = useTestDatabase();

describe("links service", () => {
  it("rolls back the link if its scrape state cannot be created", async () => {
    await testDb.database
      .prepare(
        "CREATE TRIGGER reject_scrape BEFORE INSERT ON link_scrapes BEGIN SELECT RAISE(ABORT, 'scrape unavailable'); END",
      )
      .run();
    const service = createLinksService(testDb.database, "user_test");
    await expect(service.save("https://example.com", "job")).rejects.toThrow();
    expect(await getDb(testDb.database).select().from(links)).toHaveLength(0);
  });

  it("queues cleanup only when the owner deletes a link", async () => {
    const alice = createLinksService(testDb.database, "alice");
    const bob = createLinksService(testDb.database, "bob");
    const saved = await alice.save("https://example.com", "job");
    await testDb.database
      .prepare(
        "UPDATE link_scrapes SET scrape_content_key = ? WHERE link_id = ?",
      )
      .bind("content-key", saved.id)
      .run();
    expect(await bob.delete(saved.id)).toBe(false);
    expect(
      await testDb.database.prepare("SELECT * FROM scrape_cleanup").all(),
    ).toMatchObject({ results: [] });
    expect(await alice.delete(saved.id)).toBe(true);
    expect(
      await testDb.database.prepare("SELECT key FROM scrape_cleanup").first(),
    ).toEqual({ key: "content-key" });
    expect(await alice.delete(saved.id)).toBe(false);
  });

  it("rolls back cleanup when deletion fails", async () => {
    const service = createLinksService(testDb.database, "alice");
    const saved = await service.save("https://example.com", "job");
    await testDb.database
      .prepare(
        "UPDATE link_scrapes SET scrape_content_key = ? WHERE link_id = ?",
      )
      .bind("content-key", saved.id)
      .run();
    await testDb.database
      .prepare(
        "CREATE TRIGGER reject_delete BEFORE DELETE ON links BEGIN SELECT RAISE(ABORT, 'delete unavailable'); END",
      )
      .run();
    await expect(service.delete(saved.id)).rejects.toThrow();
    expect(
      await testDb.database
        .prepare("SELECT id FROM links WHERE id = ?")
        .bind(saved.id)
        .first(),
    ).toBeTruthy();
    expect(
      await testDb.database.prepare("SELECT * FROM scrape_cleanup").all(),
    ).toMatchObject({ results: [] });
  });

  it("saves the submitted public URL immediately without fetching it", async () => {
    const fetch = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async () => {
          throw new Error("offline");
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    );
    try {
      const service = createLinksService(testDb.database, "alice");
      const saved = await service.save(
        "https://example.com/redirect?x=1",
        "job",
      );
      expect(fetch).not.toHaveBeenCalled();
      expect(saved).toMatchObject({
        url: "https://example.com/redirect?x=1",
        host: "example.com",
        title: "example.com",
        description: null,
        image: null,
        scrapeStatus: "pending",
        scrapeKey: "job",
      });
      const stored = await getDb(testDb.database)
        .select()
        .from(links)
        .where(eq(links.id, saved.id))
        .get();
      expect(stored?.url).toBe(saved.url);
    } finally {
      fetch.mockRestore();
    }
  });

  it("rejects local, special-purpose and invalid addresses before saving", async () => {
    const service = createLinksService(testDb.database, "user_test");
    for (const url of [
      "http://localhost",
      "http://api.localhost.",
      "http://router.local",
      "http://intranet",
      "http://127.0.0.1",
      "http://2130706433",
      "http://0x7f000001",
      "http://10.0.0.1",
      "http://169.254.169.254",
      "http://100.64.0.1",
      "http://192.0.2.1",
      "http://224.0.0.1",
      "http://[::1]",
      "http://[fc00::1]",
      "http://[fe80::1]",
      "http://[::ffff:127.0.0.1]",
      "https://user:pass@example.com",
      "file:///etc/passwd",
    ])
      await expect(service.save(url)).rejects.toThrow();
    expect(await getDb(testDb.database).select().from(links)).toHaveLength(0);
    for (const url of [
      "https://example.com",
      "https://8.8.8.8",
      "https://[2606:4700:4700::1111]",
    ])
      await service.save(url);
    expect(await getDb(testDb.database).select().from(links)).toHaveLength(3);
  });

  it("keeps links isolated between users", async () => {
    const alice = createLinksService(testDb.database, "alice");
    const bob = createLinksService(testDb.database, "bob");
    const saved = await alice.save("https://example.com/private");
    expect((await alice.list(1, 20)).items.map((link) => link.id)).toContain(
      saved.id,
    );
    expect((await bob.list(1, 20)).items).toHaveLength(0);
    expect(await bob.delete(saved.id)).toBe(false);
  });
});
