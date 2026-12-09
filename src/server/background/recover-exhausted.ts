import type { D1Database } from "@cloudflare/workers-types";

// The old policy stopped after five attempts. Only codes that were unambiguously
// temporary under that policy can be safely rescheduled without operator input.
export async function recoverExhausted(
  db: D1Database,
  task: "scrape" | "enrichment",
) {
  const query =
    task === "scrape"
      ? `UPDATE link_scrapes SET scrape_status = 'pending', scrape_retry_at = unixepoch() + 21600 + abs(random() % 3600), scrape_lease = NULL, scrape_lease_until = NULL
WHERE link_id IN (SELECT link_id FROM link_scrapes WHERE scrape_status = 'failed' AND scrape_attempts >= 5 AND scrape_key IS NOT NULL AND (
  scrape_error IN ('request_failed', 'request_failed:408', 'request_failed:429', 'invalid_response', 'internal_error', 'page_unavailable:408', 'page_unavailable:429')
  OR scrape_error GLOB 'request_failed:5[0-9][0-9]'
  OR scrape_error GLOB 'page_unavailable:5[0-9][0-9]'
) ORDER BY link_id LIMIT 100)`
      : `UPDATE link_enrichments SET status = 'pending', retry_at = unixepoch() + 21600 + abs(random() % 3600), lease = NULL, lease_until = NULL
WHERE link_id IN (SELECT link_id FROM link_enrichments WHERE status = 'failed' AND attempts >= 5 AND last_error IN ('invalid_json', 'invalid_response', 'timeout', 'processing_error') ORDER BY link_id LIMIT 100)`;
  await db.prepare(query).run();
}
