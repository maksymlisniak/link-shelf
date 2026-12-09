import { describe, expect, it } from "bun:test";
import { useTestDatabase } from "../../../test/database";
import { app } from "../index";
import { jobFingerprint } from "../background/job-fingerprint";

const testDb = useTestDatabase();
const password = "a-long-test-password";
const auth = `Basic ${btoa(`admin:${password}`)}`;
const env = () => ({
  DB: testDb.database,
  ADMIN_PASSWORD: password,
  AI_DAILY_REQUEST_LIMIT: "50",
  ADMIN_LOGIN_LIMITER: { limit: async () => ({ success: true }) },
});
describe("admin dashboard", () => {
  it("requires a password and disables caching", async () => {
    const unauthenticated = await app.request("/admin", {}, env());
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get("www-authenticate")).toContain("Basic");
    expect(unauthenticated.headers.get("cache-control")).toBe("no-store");
    const wrong = await app.request(
      "/admin",
      { headers: { Authorization: `Basic ${btoa("admin:wrong")}` } },
      env(),
    );
    expect(wrong.status).toBe(401);
    const disabled = await app.request(
      "/admin",
      { headers: { Authorization: auth } },
      { ...env(), ADMIN_PASSWORD: "" },
    );
    expect(disabled.status).toBe(503);
    const throttled = await app.request(
      "/admin",
      {},
      {
        ...env(),
        ADMIN_LOGIN_LIMITER: { limit: async () => ({ success: false }) },
      },
    );
    expect(throttled.status).toBe(429);
  });
  it("accepts a UTF-8 password in Basic authentication", async () => {
    const unicodePassword = "пароль-для-админки-123";
    const bytes = new TextEncoder().encode(`admin:${unicodePassword}`);
    const credentials = btoa(String.fromCharCode(...bytes));
    const response = await app.request(
      "/admin",
      { headers: { Authorization: `Basic ${credentials}` } },
      { ...env(), ADMIN_PASSWORD: unicodePassword },
    );
    expect(response.status).toBe(200);
  });
  it("shows aggregate D1 counts for authenticated requests", async () => {
    const day = new Date().toISOString().slice(0, 10);
    await testDb.database
      .prepare(
        "INSERT INTO ai_user_daily_usage(day,user_id,requests) VALUES (?, ?, ?)",
      )
      .bind(day, "private-user", 3)
      .run();
    const response = await app.request(
      "/admin",
      { headers: { Authorization: auth } },
      env(),
    );
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain("3 / 50");
    expect(body).toContain("Users active today");
    expect(body).not.toContain("private-user");
  });
});

describe("background issue dashboard", () => {
  it("shows repeatedly failing tasks even while their retry is in the future", async () => {
    const now = Math.floor(Date.now() / 1000);
    await testDb.database
      .prepare(
        "INSERT INTO links(id,user_id,url,title,host) VALUES (9,'u','https://example.com','Example','example.com')",
      )
      .run();
    await testDb.database
      .prepare(
        "INSERT INTO link_scrapes(link_id,scrape_status,scrape_key,scrape_attempts,scrape_retry_at,scrape_error) VALUES (9,'pending','job',5,?,'request_failed')",
      )
      .bind(now + 21600)
      .run();
    const response = await app.request(
      "/admin",
      { headers: { Authorization: auth } },
      env(),
    );
    const html = await response.text();
    expect(html).toContain("Repeated failures");
    expect(html).toContain(
      "<td>scrape</td><td>9</td><td>5</td><td>request_failed</td>",
    );
  });
  it("shows current task state, excludes future retries and active leases, and escapes stored errors", async () => {
    const now = Math.floor(Date.now() / 1000);
    const db = testDb.database;
    for (const id of [1, 2, 3, 4, 5])
      await db
        .prepare(
          "INSERT INTO links(id,user_id,url,title,host,created_at) VALUES (?, 'u', 'https://example.com', 'Example', 'example.com', ?)",
        )
        .bind(id, now - 7200)
        .run();
    await db
      .prepare(
        "INSERT INTO link_scrapes(link_id,scrape_status,scrape_key,scrape_error,scrape_attempts) VALUES (1,'failed','x','<script>unsafe</script>',3), (2,'pending','y',NULL,0)",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO link_enrichments(link_id,content_key,status,retry_at,lease_until) VALUES (3,'a','pending',?,NULL), (4,'b','pending',NULL,?), (5,'c','complete',NULL,NULL)",
      )
      .bind(now + 3600, now + 3600)
      .run();
    const receiptId = crypto.randomUUID();
    await db
      .prepare(
        "INSERT INTO dead_letter_receipts(id,queue,message_id,task,link_id,job_fingerprint) VALUES (?, 'dlq','msg','enrichment',5,?)",
      )
      .bind(receiptId, await jobFingerprint("enrichment", 5, "u", "c"))
      .run();
    await db
      .prepare(
        "INSERT INTO dead_letter_receipts(id,queue,message_id,task,link_id,job_fingerprint) VALUES (?, 'dlq','old-msg','enrichment',5,?)",
      )
      .bind(
        crypto.randomUUID(),
        await jobFingerprint("enrichment", 5, "u", "old-content"),
      )
      .run();
    const response = await app.request(
      "/admin",
      { headers: { Authorization: auth } },
      env(),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("missing, replaced, or unverified");
    expect(html).toContain("Unreviewed dead letters");
    expect(html).toContain("&lt;script&gt;unsafe&lt;/script&gt;");
    expect(html).not.toContain("<script>unsafe</script>");
    expect(html).toContain("<td>complete</td>");
    expect(html).toContain("<td>scrape</td><td>2</td>");
    expect(html).not.toContain("<td>enrichment</td><td>3</td>");
    expect(html).not.toContain("<td>enrichment</td><td>4</td>");
    expect(html).toContain(receiptId);
  });
  it("only marks a receipt reviewed for authenticated same-origin requests", async () => {
    const id = crypto.randomUUID();
    await testDb.database
      .prepare(
        "INSERT INTO dead_letter_receipts(id,queue,message_id,task) VALUES (?, 'dlq','msg','scrape')",
      )
      .bind(id)
      .run();
    const init = {
      method: "POST",
      headers: {
        Authorization: auth,
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: "https://evil.example",
      },
      body: `id=${id}`,
    };
    expect(
      (await app.request("http://localhost/admin/review", init, env())).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          "http://localhost/admin/review",
          { ...init, headers: { ...init.headers, Origin: "http://localhost" } },
          env(),
        )
      ).status,
    ).toBe(303);
    expect(
      await testDb.database
        .prepare("SELECT reviewed_at FROM dead_letter_receipts WHERE id = ?")
        .bind(id)
        .first(),
    ).toMatchObject({ reviewed_at: expect.any(Number) });
  });
});
