import type { D1Database, Message } from "@cloudflare/workers-types";
import { getDb } from "../db/db";
import { deadLetterReceipts } from "../db/schema";
import { errorType } from "./logging";
import { jobFingerprint } from "./job-fingerprint";

const deadLetterQueues: Record<string, "scrape" | "enrichment"> = {
  "link-shelf-scrape-dev-dlq": "scrape",
  "link-shelf-enrich-dev-dlq": "enrichment",
  "link-shelf-scrape-production-dlq": "scrape",
  "link-shelf-enrich-production-dlq": "enrichment",
};

export function deadLetterTask(queue: string) {
  return Object.hasOwn(deadLetterQueues, queue)
    ? deadLetterQueues[queue]
    : undefined;
}

export async function recordDeadLetter(
  queue: string,
  task: "scrape" | "enrichment",
  message: Message<unknown>,
  database: D1Database,
) {
  try {
    if (
      typeof message.id !== "string" ||
      !message.id ||
      message.id.length > 256
    )
      throw new Error("Invalid queue message ID");
    const body =
      message.body && typeof message.body === "object"
        ? (message.body as {
            linkId?: unknown;
            userId?: unknown;
            key?: unknown;
            contentKey?: unknown;
          })
        : undefined;
    const linkId =
      typeof body?.linkId === "number" &&
      Number.isSafeInteger(body.linkId) &&
      body.linkId > 0
        ? body.linkId
        : null;
    const fingerprint = await jobFingerprint(
      task,
      linkId,
      body?.userId,
      task === "scrape" ? body?.key : body?.contentKey,
    );
    await getDb(database)
      .insert(deadLetterReceipts)
      .values({
        id: crypto.randomUUID(),
        queue,
        messageId: message.id,
        task,
        linkId,
        jobFingerprint: fingerprint,
      })
      .onConflictDoNothing({
        target: [deadLetterReceipts.queue, deadLetterReceipts.messageId],
      });
    message.ack();
  } catch (error) {
    console.error({
      event: "dead_letter_record_failed",
      message: "A dead-letter message could not be saved to D1.",
      task,
      errorType: errorType(error),
      deliveryAttempt: message.attempts,
      retryDelaySeconds: 900,
      nextAction:
        "The DLQ message will be retried; its retention limit still applies.",
    });
    message.retry({ delaySeconds: 900 });
  }
}
