import worker from "../src/server/index";
import type { MessageBatch } from "@cloudflare/workers-types";
import type { AppEnv } from "../src/server/middlewares/auth";
import type { EnrichmentJob } from "../src/server/enrichment/service";
import type { ScrapeJob } from "../src/server/scraping/service";

export default {
  ...worker,
  queue(
    batch: MessageBatch<ScrapeJob | EnrichmentJob>,
    env: AppEnv["Bindings"],
  ) {
    return worker.queue(batch, {
      ...env,
      AI: {
        run: async () => {
          if (
            (env as AppEnv["Bindings"] & { AI_FAIL_FIRST_FIVE?: string })
              .AI_FAIL_FIRST_FIVE
          ) {
            const row = await env.DB.prepare(
              "SELECT attempts FROM link_enrichments LIMIT 1",
            ).first<{ attempts: number }>();
            if ((row?.attempts ?? 0) < 5)
              throw new Error("temporary test failure");
          }
          return {
            response: {
              summary: "Integration summary",
              keyPoints: ["Integration point"],
              tags: ["Integration"],
            },
          };
        },
      },
    });
  },
};
