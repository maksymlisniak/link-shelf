import { Hono } from "hono";
import type { D1Database } from "@cloudflare/workers-types";
import { createLinksRoutes } from "./links/routes";
// import { protectStaging } from "./middleware/auth";
const app = new Hono<{ Bindings: { DB: D1Database } }>();

app.get("/api/health", (c) => c.json("Healthy"));
app.route("/api/links", createLinksRoutes());

export default app;
