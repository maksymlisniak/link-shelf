import { describe, expect, it } from "bun:test";
import { migrate } from "drizzle-orm/d1/migrator";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import type { D1Database } from "@cloudflare/workers-types";
import { getDb } from "../db/db";

describe("DLQ consumer integration", () => {
  it("receives a real queue message and persists a receipt to D1", async () => {
    const build = await Bun.build({
      entrypoints: [`${import.meta.dir}/../../../test/enrichment-worker.ts`],
      target: "browser",
    });
    if (!build.success) throw new Error("Could not build test worker");
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: await build.outputs[0].text(),
        compatibilityDate: "2026-12-05",
        d1Databases: ["DB"],
        queueProducers: { DLQ: "link-shelf-enrich-dev-dlq" },
        queueConsumers: {
          "link-shelf-enrich-dev-dlq": { maxBatchSize: 1, maxBatchTimeout: 1 },
        },
      }),
    );
    try {
      const db = (await mf.getD1Database("DB")) as unknown as D1Database;
      await migrate(getDb(db), {
        migrationsFolder: `${import.meta.dir}/../db/migrations`,
      });
      await (
        await mf.getQueueProducer("DLQ")
      ).send({
        kind: "enrichment",
        linkId: 17,
        userId: "user",
        contentKey: "content-key",
      });
      let receipt: {
        task: string;
        link_id: number;
        job_fingerprint: string;
      } | null = null;
      for (let i = 0; i < 80; i++) {
        receipt = await db
          .prepare(
            "SELECT task,link_id,job_fingerprint FROM dead_letter_receipts",
          )
          .first();
        if (receipt) break;
        await Bun.sleep(100);
      }
      expect(receipt).toMatchObject({ task: "enrichment", link_id: 17 });
      expect(receipt?.job_fingerprint).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      await mf.dispose();
    }
  }, 20000);
});
