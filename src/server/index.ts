import { Hono } from "hono";
import { adminRoutes } from "./admin/routes";
import { errorType } from "./background/logging";
import { deadLetterTask, recordDeadLetter } from "./background/dead-letters";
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

async function scheduledStep(name: string, run: () => Promise<void>) {
  try {
    await run();
  } catch (error) {
    console.error({
      event: "background_scheduled_step_failed",
      message: "A scheduled background maintenance step failed.",
      step: name,
      errorType: errorType(error),
      nextAction: "The next scheduled run can try this step again.",
    });
    throw error;
  }
}

export { app };
export default {
  fetch: app.fetch,
  async scheduled(_event: unknown, env: AppEnv["Bindings"]) {
    try {
      await scheduledStep("recover_scrapes", () => recoverPendingScrapes(env));
    } finally {
      try {
        await scheduledStep("cleanup_scrape_objects", () =>
          cleanupScrapeObjects(env),
        );
      } finally {
        await scheduledStep("recover_enrichments", () =>
          recoverPendingEnrichments(env),
        );
      }
    }
  },
  async queue(
    batch: MessageBatch<ScrapeJob | EnrichmentJob>,
    env: AppEnv["Bindings"],
  ) {
    const deadLetter = deadLetterTask(batch.queue);
    for (const message of batch.messages) {
      if (deadLetter) {
        await recordDeadLetter(batch.queue, deadLetter, message, env.DB);
        continue;
      }
      try {
        if ("kind" in message.body && message.body.kind === "enrichment") {
          const delay = await processEnrichment(message.body, env);
          if (delay) message.retry({ delaySeconds: delay });
          else message.ack();
        } else {
          await processScrape(message.body as ScrapeJob, env);
          message.ack();
        }
      } catch (error) {
        // If a task could not persist its outcome, let Queues redeliver the message.
        const body: unknown = message.body;
        const record =
          body && typeof body === "object"
            ? (body as { kind?: unknown; linkId?: unknown })
            : undefined;
        console.error({
          event: "background_queue_processing_failed",
          message:
            "A queue message could not be processed or its outcome could not be saved.",
          task:
            record?.kind === "enrichment" ? "enrichment" : "scrape_or_unknown",
          linkId:
            typeof record?.linkId === "number" &&
            Number.isSafeInteger(record.linkId)
              ? record.linkId
              : undefined,
          queue: batch.queue,
          deliveryAttempt: message.attempts,
          errorType: errorType(error),
          retryDelaySeconds: 60,
          nextAction:
            "The queue will retry delivery; its configured retry and dead-letter limits apply.",
        });
        message.retry({ delaySeconds: 60 });
      }
    }
  },
};
