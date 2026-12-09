import { describe, expect, it, mock, spyOn } from "bun:test";
import type { MessageBatch } from "@cloudflare/workers-types";
import type { AppEnv } from "../middlewares/auth";
import type { EnrichmentJob } from "../enrichment/service";
import worker from "../index";

describe("queue failure logs", () => {
  it("identifies enrichment and queue redelivery without logging payload secrets", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    const retry = mock(() => {});
    try {
      const body = {
        kind: "enrichment",
        linkId: 17,
        userId: "private-user",
        contentKey: "private-key",
      };
      const batch = {
        queue: "enrich-dev",
        messages: [{ body, attempts: 2, retry }],
      } as unknown as MessageBatch<EnrichmentJob>;
      await worker.queue(batch, {} as AppEnv["Bindings"]);
      expect(retry).toHaveBeenCalledWith({ delaySeconds: 60 });
      const event = log.mock.calls[0][0];
      expect(event).toMatchObject({
        event: "background_queue_processing_failed",
        task: "enrichment",
        linkId: 17,
        queue: "enrich-dev",
        deliveryAttempt: 2,
        retryDelaySeconds: 60,
      });
      expect(JSON.stringify(event)).not.toContain("private");
    } finally {
      log.mockRestore();
    }
  });
});
