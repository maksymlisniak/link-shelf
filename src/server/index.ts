import { Hono } from "hono";
import { adminRoutes } from "./admin/routes";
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
import { processEnrichment, type EnrichmentJob } from "./enrichment/service";
import { recoverPendingEnrichments } from "./enrichment/dispatch";
import type { MessageBatch } from "@cloudflare/workers-types";
// import { protectStaging } from "./middleware/auth";
const app = new Hono<AppEnv>();

app.route("/admin", adminRoutes);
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
      try {
        await cleanupScrapeObjects(env);
      } finally {
        await recoverPendingEnrichments(env);
      }
    }
  },
  async queue(
    batch: MessageBatch<ScrapeJob | EnrichmentJob>,
    env: AppEnv["Bindings"],
  ) {
    for (const message of batch.messages) {
      try {
        if ("kind" in message.body && message.body.kind === "enrichment") {
          const delay = await processEnrichment(message.body, env);
          if (delay) message.retry({ delaySeconds: delay });
          else message.ack();
        } else {
          await processScrape(message.body as ScrapeJob, env);
          message.ack();
        }
      } catch {
        // If D1 could not persist the outcome, let Queues redeliver the message.
        console.error({ event: "scrape_state_update_failed" });
        message.retry({ delaySeconds: 60 });
      }
    }
  },
};
