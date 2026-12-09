import { Hono } from "hono";
import type { AppEnv } from "../middlewares/auth";

async function sameSecret(left: string, right: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all(
    [left, right].map((value) =>
      crypto.subtle.digest("SHA-256", encoder.encode(value)),
    ),
  );
  const x = new Uint8Array(a),
    y = new Uint8Array(b);
  let difference = 0;
  for (let i = 0; i < x.length; i++) difference |= x[i] ^ y[i];
  return difference === 0;
}

export const adminRoutes = new Hono<AppEnv>();
adminRoutes.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  );
  const password = c.env.ADMIN_PASSWORD;
  if (!password || password.length < 16 || !c.env.ADMIN_LOGIN_LIMITER)
    return c.text("Admin access is not configured", 503);
  let supplied = "";
  const header = c.req.header("Authorization") ?? "";
  if (header.startsWith("Basic ")) {
    try {
      const bytes = Uint8Array.from(atob(header.slice(6)), (byte) =>
        byte.charCodeAt(0),
      );
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (decoded.startsWith("admin:")) supplied = decoded.slice(6);
    } catch {
      /* Invalid credentials. */
    }
  }
  if (!(await sameSecret(supplied, password))) {
    try {
      const { success } = await c.env.ADMIN_LOGIN_LIMITER.limit({
        key: c.req.header("CF-Connecting-IP") || "unknown",
      });
      if (!success) return c.text("Too many attempts", 429);
    } catch {
      return c.text("Admin access is unavailable", 503);
    }
    c.header(
      "WWW-Authenticate",
      'Basic realm="LinkShelf admin", charset="UTF-8"',
    );
    return c.text("Unauthorized", 401);
  }
  await next();
});

adminRoutes.get("/", async (c) => {
  const day = new Date().toISOString().slice(0, 10);
  const [usage, jobs, users, waitingUsers] = await Promise.all([
    c.env.DB.prepare(
      "SELECT COALESCE((SELECT requests FROM ai_daily_usage WHERE day = ?), 0) AS requests",
    )
      .bind(day)
      .first<{ requests: number }>(),
    c.env.DB.prepare(
      "SELECT SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending, SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed, SUM(CASE WHEN status = 'complete' THEN 1 ELSE 0 END) AS complete, MIN(CASE WHEN status = 'pending' THEN (SELECT created_at FROM links WHERE links.id = link_enrichments.link_id) END) AS oldest FROM link_enrichments",
    ).first<{
      pending: number | null;
      failed: number | null;
      complete: number | null;
      oldest: number | null;
    }>(),
    c.env.DB.prepare(
      "SELECT COUNT(*) AS users FROM ai_user_daily_usage WHERE day = ? AND requests > 0",
    )
      .bind(day)
      .first<{ users: number }>(),
    c.env.DB.prepare(
      "SELECT COUNT(DISTINCT links.user_id) AS users FROM link_enrichments JOIN links ON links.id = link_enrichments.link_id WHERE link_enrichments.status = 'pending'",
    ).first<{ users: number }>(),
  ]);
  const configured = c.env.AI_DAILY_REQUEST_LIMIT;
  const limit =
    configured &&
    /^[1-9]\d*$/.test(configured) &&
    Number.isSafeInteger(Number(configured))
      ? Number(configured)
      : 5;
  const n = (value: number | null | undefined) =>
    Number.isFinite(value) ? String(value) : "0";
  const oldest = jobs?.oldest
    ? new Date(jobs.oldest * 1000)
        .toISOString()
        .replace("T", " ")
        .replace(".000Z", " UTC")
    : "—";
  return c.html(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>AI overview · LinkShelf</title><style>body{font:16px/1.5 system-ui,sans-serif;background:#f6f7f5;color:#18231d;margin:0}main{max-width:960px;margin:0 auto;padding:clamp(24px,6vw,64px) 20px}.label{color:#567067;font-size:.8rem;text-transform:uppercase;letter-spacing:.1em}h1{font-size:clamp(2rem,5vw,3rem);margin:.4rem 0}p{color:#53645b}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:14px;margin:32px 0}.card{background:white;border:1px solid #dfe7df;border-radius:16px;padding:22px}.value{font-size:2rem;font-weight:700;margin-top:8px}.wide{grid-column:1/-1}.small{font-size:1.1rem}@media(prefers-color-scheme:dark){body{background:#121c17;color:#edf5ee}p,.label{color:#a7baac}.card{background:#1d2b22;border-color:#344b3b}}</style></head><body><main><div class="label">LinkShelf · Administration</div><h1>AI overview</h1><p>Queue and usage snapshot · ${day} UTC</p><div class="grid"><div class="card"><div class="label">Attempts today</div><div class="value">${n(usage?.requests)} / ${n(limit)}</div></div><div class="card"><div class="label">Users active today</div><div class="value">${n(users?.users)}</div></div><div class="card"><div class="label">Pending</div><div class="value">${n(jobs?.pending)}</div></div><div class="card"><div class="label">Users waiting</div><div class="value">${n(waitingUsers?.users)}</div></div><div class="card"><div class="label">Failed</div><div class="value">${n(jobs?.failed)}</div></div><div class="card"><div class="label">Completed</div><div class="value">${n(jobs?.complete)}</div></div><div class="card wide"><div class="label">Oldest pending link created</div><div class="value small">${oldest}</div></div></div><p>Reload this page to refresh the snapshot.</p></main></body></html>`,
  );
});
