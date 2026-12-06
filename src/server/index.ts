import { Hono } from "hono";
import { createLinksRoutes } from "./links/routes";
import { authenticateWithClerk, checkAuthConfig, requireUser, type AppEnv } from "./middlewares/auth";
// import { protectStaging } from "./middleware/auth";
const app = new Hono<AppEnv>();

app.get("/api/health", (c) => c.json("Healthy"));
app.use("/api/links/*", async (c, next) => { c.header("Cache-Control", "no-store"); await next(); });
app.use("/api/links/*", checkAuthConfig, authenticateWithClerk, requireUser);
app.route("/api/links", createLinksRoutes());

export default app;
