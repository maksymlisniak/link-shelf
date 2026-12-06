import { Hono } from "hono";
import * as Sentry from "@sentry/cloudflare";
import type { D1Database } from "@cloudflare/workers-types";
import { createLinksRoutes } from "./links/routes";
// import { protectStaging } from "./middleware/auth";
type Bindings = { DB: D1Database; SENTRY_DSN?: string; ENVIRONMENT?: string };
const app = new Hono<{ Bindings: Bindings }>();

app.use(Sentry.honoMiddleware(app));
app.get("/api/health", (c) => c.json("Healthy"));
app.route("/api/links", createLinksRoutes());

export default Sentry.withSentry((env: Bindings) => ({
  dsn: env.SENTRY_DSN,
  environment: env.ENVIRONMENT || "development",
  tracesSampleRate: env.ENVIRONMENT === "production" ? 0.1 : 1.0,
}), app);
