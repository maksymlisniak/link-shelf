import { describe, expect, it } from "bun:test";
import { useTestDatabase } from "../../../test/database";
import { app } from "../index";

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
