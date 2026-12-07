import { Hono } from "hono";
import { createLinksRoutes } from "./links/routes";
import {
  authenticateWithClerk,
  checkAuthConfig,
  requireUser,
  type AppEnv,
} from "./middlewares/auth";
import {
  cleanupScrapeObjects,
  processScrape,
  recoverPendingScrapes,
  type ScrapeJob,
} from "./scraping/service";
import type { MessageBatch } from "@cloudflare/workers-types";
// import { protectStaging } from "./middleware/auth";
const app = new Hono<AppEnv>();

app.get("/api/health", (c) => c.json("Healthy"));
app.use("/api/links/*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});
app.use("/api/links/*", checkAuthConfig, authenticateWithClerk, requireUser);
app.route("/api/links", createLinksRoutes());

export { app };
export default {
  fetch: app.fetch,
  async scheduled(_event: unknown, env: AppEnv["Bindings"]) {
    try {
      await recoverPendingScrapes(env);
    } finally {
      await cleanupScrapeObjects(env);
    }
  },
  async queue(batch: MessageBatch<ScrapeJob>, env: AppEnv["Bindings"]) {
    for (const message of batch.messages) {
      try {
        await processScrape(message.body, env);
        message.ack();
      } catch {
        // If D1 could not persist the outcome, let Queues redeliver the message.
        console.error({ event: "scrape_state_update_failed" });
        message.retry({ delaySeconds: 60 });
      }
    }
  },
};
