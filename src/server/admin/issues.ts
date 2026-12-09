import type { D1Database } from "@cloudflare/workers-types";
import { jobFingerprint } from "../background/job-fingerprint";

type Issue = {
  task: string;
  link_id: number;
  status: string;
  attempts: number;
  reason: string | null;
  ready_since: number | null;
};
type Receipt = {
  id: string;
  task: string;
  link_id: number | null;
  received_at: number;
  reviewed_at: number | null;
  current_status: string | null;
  attempts: number | null;
  reason: string | null;
  job_fingerprint: string | null;
  owner: string | null;
  current_key: string | null;
};
const failedSql = `SELECT 'scrape' AS task, link_id, scrape_status AS status, scrape_attempts AS attempts, scrape_error AS reason, NULL AS ready_since FROM link_scrapes WHERE scrape_status = 'failed'
UNION ALL SELECT 'enrichment', link_id, status, attempts, last_error, NULL FROM link_enrichments WHERE status = 'failed'`;
const repeatedSql = `SELECT 'scrape' AS task, link_id, scrape_status AS status, scrape_attempts AS attempts, scrape_error AS reason, scrape_retry_at AS ready_since FROM link_scrapes WHERE scrape_status = 'pending' AND scrape_attempts >= 5
UNION ALL SELECT 'enrichment', link_id, status, attempts, last_error, retry_at FROM link_enrichments WHERE status = 'pending' AND attempts >= 5`;
const recoverySql = `SELECT 'scrape' AS task, link_id, scrape_status AS status, recovery_attempts AS attempts, scrape_error AS reason, recovery_next_at AS ready_since FROM link_scrapes WHERE scrape_status = 'pending' AND recovery_attempts >= 5
UNION ALL SELECT 'enrichment', link_id, status, recovery_attempts, last_error, recovery_next_at FROM link_enrichments WHERE status = 'pending' AND recovery_attempts >= 5`;
// Initial tasks do not have a creation timestamp; link creation is an approximate proxy and may predate enrichment.
const delayedSql = `SELECT 'scrape' AS task, s.link_id, s.scrape_status AS status, s.scrape_attempts AS attempts, s.scrape_error AS reason, COALESCE(s.scrape_retry_at, l.created_at) AS ready_since
FROM link_scrapes s JOIN links l ON l.id = s.link_id WHERE s.scrape_status = 'pending' AND s.scrape_key IS NOT NULL AND COALESCE(s.scrape_retry_at, l.created_at) <= ? AND (s.scrape_lease_until IS NULL OR s.scrape_lease_until < ?)
UNION ALL SELECT 'enrichment', e.link_id, e.status, e.attempts, e.last_error, COALESCE(e.retry_at, l.created_at)
FROM link_enrichments e JOIN links l ON l.id = e.link_id WHERE e.status = 'pending' AND COALESCE(e.retry_at, l.created_at) <= ? AND (e.lease_until IS NULL OR e.lease_until < ?)`;
const receiptsSql = `SELECT d.id, d.task, d.link_id, d.received_at, d.reviewed_at, d.job_fingerprint, l.user_id AS owner, CASE d.task WHEN 'scrape' THEN s.scrape_key ELSE e.content_key END AS current_key,
CASE d.task WHEN 'scrape' THEN s.scrape_status ELSE e.status END AS current_status,
CASE d.task WHEN 'scrape' THEN s.scrape_attempts ELSE e.attempts END AS attempts,
CASE d.task WHEN 'scrape' THEN s.scrape_error ELSE e.last_error END AS reason
FROM dead_letter_receipts d LEFT JOIN links l ON l.id = d.link_id LEFT JOIN link_scrapes s ON d.task = 'scrape' AND s.link_id = d.link_id LEFT JOIN link_enrichments e ON d.task = 'enrichment' AND e.link_id = d.link_id`;

export async function getIssues(
  db: D1Database,
  now = Math.floor(Date.now() / 1000),
) {
  const cutoff = now - 30 * 60;
  const [
    unreviewed,
    reviewed,
    failed,
    delayed,
    repeated,
    recovery,
    unreviewedCount,
    failedCount,
    delayedCount,
    repeatedCount,
    recoveryCount,
  ] = await Promise.all([
    db
      .prepare(
        `${receiptsSql} WHERE d.reviewed_at IS NULL ORDER BY d.received_at DESC, d.id DESC LIMIT 100`,
      )
      .all<Receipt>(),
    db
      .prepare(
        `${receiptsSql} WHERE d.reviewed_at IS NOT NULL ORDER BY d.reviewed_at DESC, d.id DESC LIMIT 20`,
      )
      .all<Receipt>(),
    db
      .prepare(`SELECT * FROM (${failedSql}) ORDER BY link_id DESC LIMIT 100`)
      .all<Issue>(),
    db
      .prepare(
        `SELECT * FROM (${delayedSql}) ORDER BY ready_since, link_id LIMIT 100`,
      )
      .bind(cutoff, now, cutoff, now)
      .all<Issue>(),
    db
      .prepare(
        `SELECT * FROM (${repeatedSql}) ORDER BY attempts DESC, link_id LIMIT 100`,
      )
      .all<Issue>(),
    db
      .prepare(
        `SELECT * FROM (${recoverySql}) ORDER BY attempts DESC, link_id LIMIT 100`,
      )
      .all<Issue>(),
    db
      .prepare(
        "SELECT COUNT(*) AS count FROM dead_letter_receipts WHERE reviewed_at IS NULL",
      )
      .first<{ count: number }>(),
    db
      .prepare(`SELECT COUNT(*) AS count FROM (${failedSql})`)
      .first<{ count: number }>(),
    db
      .prepare(`SELECT COUNT(*) AS count FROM (${delayedSql})`)
      .bind(cutoff, now, cutoff, now)
      .first<{ count: number }>(),
    db
      .prepare(`SELECT COUNT(*) AS count FROM (${repeatedSql})`)
      .first<{ count: number }>(),
    db
      .prepare(`SELECT COUNT(*) AS count FROM (${recoverySql})`)
      .first<{ count: number }>(),
  ]);
  // A numeric link ID can be reused after deletion. Only associate state when the job identity matches.
  const verify = async (rows: Receipt[]) =>
    Promise.all(
      rows.map(async (row) => {
        const task =
          row.task === "scrape" || row.task === "enrichment" ? row.task : null;
        const fingerprint = task
          ? await jobFingerprint(task, row.link_id, row.owner, row.current_key)
          : null;
        const matches =
          fingerprint !== null && fingerprint === row.job_fingerprint;
        return {
          ...row,
          current_status: matches ? row.current_status : null,
          attempts: matches ? row.attempts : null,
          reason: matches ? row.reason : null,
        };
      }),
    );
  return {
    unreviewed: await verify(unreviewed.results),
    reviewed: await verify(reviewed.results),
    failed: failed.results,
    delayed: delayed.results,
    repeated: repeated.results,
    recovery: recovery.results,
    unreviewedCount: unreviewedCount?.count ?? 0,
    failedCount: failedCount?.count ?? 0,
    delayedCount: delayedCount?.count ?? 0,
    repeatedCount: repeatedCount?.count ?? 0,
    recoveryCount: recoveryCount?.count ?? 0,
  };
}

const escape = (value: unknown) =>
  String(value ?? "—").replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ]!,
  );
const timestamp = (seconds: number | null) =>
  seconds && Number.isFinite(seconds)
    ? new Date(seconds * 1000)
        .toISOString()
        .replace("T", " ")
        .replace(".000Z", " UTC")
    : "—";
const issueRows = (items: Issue[]) =>
  items
    .map(
      (item) =>
        `<tr><td>${escape(item.task)}</td><td>${escape(item.link_id)}</td><td>${escape(item.attempts)}</td><td>${escape(item.reason)}</td><td>${escape(timestamp(item.ready_since))}</td></tr>`,
    )
    .join("");
const receiptRows = (items: Receipt[], reviewable: boolean) =>
  items
    .map(
      (item) =>
        `<tr><td>${escape(timestamp(item.received_at))}</td><td>${escape(item.task)}</td><td>${escape(item.link_id)}</td><td>${escape(item.current_status ?? "missing, replaced, or unverified")}</td><td>${escape(item.attempts)}</td><td>${escape(item.reason)}</td><td>${reviewable ? `<form method="post" action="/admin/review"><input type="hidden" name="id" value="${escape(item.id)}"><button type="submit">Mark reviewed</button></form>` : escape(timestamp(item.reviewed_at))}</td></tr>`,
    )
    .join("");
const table = (headings: string[], rows: string) =>
  rows
    ? `<div class="table-wrap" role="region" aria-label="Issue details" tabindex="0"><table><thead><tr>${headings.map((label) => `<th scope="col">${escape(label)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`
    : '<p class="empty">Nothing to show.</p>';

export function renderIssues(data: Awaited<ReturnType<typeof getIssues>>) {
  const receiptHeadings = [
    "Received UTC",
    "Task",
    "Link ID",
    "Current status",
    "Attempts",
    "Current reason",
    "Action",
  ];
  const issueHeadings = [
    "Task",
    "Link ID",
    "Attempts",
    "Last reason",
    "Ready since UTC",
  ];
  return `<section aria-labelledby="issues"><h2 id="issues">Background issues</h2><p>Review the current task state and logs before retrying. DLQ records are historical and are not retried automatically.</p>
  <div class="card section"><h3>Unreviewed dead letters <span class="count">${data.unreviewedCount}</span></h3><p>Showing up to 100. Current state may have changed since the message entered the DLQ.</p>${table(receiptHeadings, receiptRows(data.unreviewed, true))}</div>
  <div class="card section"><h3>Failed tasks <span class="count">${data.failedCount}</span></h3><p>Showing up to 100. The database does not record when these failures occurred.</p>${table(issueHeadings, issueRows(data.failed))}</div>
  <div class="card section"><h3>Repeated failures <span class="count">${data.repeatedCount}</span></h3><p>Pending tasks with at least five failures, including those waiting for their next retry. Showing up to 100.</p>${table(["Task", "Link ID", "Attempts", "Last reason", "Next retry UTC"], issueRows(data.repeated))}</div>
  <div class="card section"><h3>Repeated recovery dispatch attempts <span class="count">${data.recoveryCount}</span></h3><p>Pending tasks with at least five recovery dispatch attempts without a successful claim. Attempts include failed or uncertain queue sends; investigate the queue and logs. Showing up to 100.</p>${table(["Task", "Link ID", "Dispatch attempts", "Last reason", "Next dispatch UTC"], issueRows(data.recovery))}</div>
  <div class="card section"><h3>Ready but waiting over 30 minutes <span class="count">${data.delayedCount}</span></h3><p>Showing up to 100. Active leases and future retry times are excluded. For tasks without a retry time, link creation is an approximate start time.</p>${table(issueHeadings, issueRows(data.delayed))}</div>
  <div class="card section"><h3>Recently reviewed</h3><p>Showing the latest 20 records.</p>${table([...receiptHeadings.slice(0, -1), "Reviewed UTC"], receiptRows(data.reviewed, false))}</div></section>`;
}
