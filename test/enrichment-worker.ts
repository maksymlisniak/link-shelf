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
        run: async () => ({
          response: {
            summary: "Integration summary",
            keyPoints: ["Integration point"],
            tags: ["Integration"],
          },
        }),
      },
    });
  },
};
