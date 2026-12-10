# Saved Curiosity

Live site: https://saved-curiosity.maxlisniak.com

A personal library for saving, searching, sharing, and exporting links. Links are private to each user. Background jobs extract page metadata and Markdown, then generate an AI summary, key points, reading time, and tags.

Built with Astro, React, TypeScript, Tailwind CSS, daisyUI, Hono, Clerk, Cloudflare Workers, D1, Queues, R2, Workers AI, Firecrawl, Drizzle ORM, and Zod.

For a walkthrough of the system, see [ARCHITECTURE.md](./ARCHITECTURE.md).

## Local development

Requires Bun and Node.js 22.23.4 or newer. Set `PUBLIC_CLERK_PUBLISHABLE_KEY` in `.env`, and set `CLERK_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY`, and `FIRECRAWL_API_KEY` in `.dev.vars`. Use keys from the same Clerk environment; keep secret keys out of Git.

```sh
bun install
bun run build:client
bun run db:migrate:dev
bun run --bun astro dev --background
bun run worker
```

Open <http://localhost:4321>. Astro proxies `/api` to the Worker on port 8787. Stop the Worker with `Ctrl+C`; manage Astro with `bun run --bun astro dev status`, `logs`, or `stop`.

Wrangler uses local D1, Queues and R2; Firecrawl and Workers AI use remote services. Cron does not run automatically locally: use `/cdn-cgi/local/explorer` on the Worker to trigger recovery jobs.

## Background processing

Saving a link stores the validated submitted URL immediately with the host as a placeholder title. A background task follows redirects with public-URL checks, extracts page metadata, and calls Firecrawl to retrieve Markdown; the card shows when preparation is pending or fails. Unavailable pages remain saved. Metadata and job state live in D1; Markdown is stored in a private R2 bucket. A separate queue starts Workers AI enrichment. Failed jobs retry, and a scheduled task recovers pending work and cleans up unused objects. AI results may be incomplete or inaccurate.

## Search

Search matches words and word prefixes across the URL, title, host, description, AI summary, key points, and tags. Results are limited to the signed-in user's links. Search updates as you type; full page content and semantic similarity are not searched.

## Application limits

| Area | Limit |
| --- | --- |
| Save requests | 10 attempts per user per 60 seconds; approximate per Cloudflare location |
| Incoming JSON / URL | 8 KiB per body; 2,048 characters per URL |
| Page metadata fetch | Up to 2 concurrent scrape consumer invocations per queue; 10 seconds, up to 5 redirects and 1 MiB of HTML per fetch |
| Pagination / export | Up to 100 links per page / 10,000 links per export |
| Firecrawl | 2 concurrent requests and 10 requests per minute per D1 database; configurable in `wrangler.jsonc`; response JSON up to 4 MiB |
| AI enrichment | 50 attempts per UTC day per D1 database, locally and in production; configurable with `AI_DAILY_REQUEST_LIMIT` |
| AI input / output | Stored Markdown up to 4 MiB; first 12,000 Markdown characters; maximum 768 output tokens |
| Background retries | Temporary failures use increasing delays, followed by retries at least 6 hours apart per task; permanent failures stop |

Limits per D1 database do not cover other applications or environments sharing the same Firecrawl or Cloudflare account. The AI request limit does not guarantee staying within the Workers AI free allowance. Cloudflare, Firecrawl, and Clerk also impose their own plan limits.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Worker health check |
| `GET` | `/api/links?page=1&limit=20` | List and search links (`q`) |
| `GET` | `/api/links/export` | Download bookmarks HTML |
| `POST` | `/api/links` | Save a link: `{"url":"https://example.com"}` |
| `POST` | `/api/links/:id/retry/:stage` | Retry a failed `scrape` or `enrichment` task |
| `DELETE` | `/api/links/:id` | Delete a link |

Link endpoints require a Clerk session token and are scoped to the authenticated user. Retry accepts only failed tasks, resets their attempt count, and returns `202` after scheduling. If queue delivery fails, cron retries it. There is currently no retry button in the UI.

Temporary failures are retried automatically with increasing delays and jitter; after the initial attempts, retries are at least 6 hours apart per task. Firecrawl `Retry-After` is respected for supported values. Permanent failures stop. Workers AI daily quota errors wait until the next UTC day without consuming a retry attempt. A safe reason code and attempt count are stored in D1; they do not contain provider messages. Cron reschedules previously exhausted tasks only when their stored reason is known to be temporary; other failed tasks remain available for investigation.

## Background processing logs

Background failures are emitted as structured objects. Search `ai_enrichment_failed`, `scrape_processing_failed`, `background_queue_processing_failed`, or `background_scheduled_step_failed` in Workers Logs. `message`, `phase` or `step`, `linkId`, `attempt`, `maxAttempts`, `retryAt` (UTC), `nextAction`, and `stateUpdated` explain the failure and recovery where applicable. `statusSource` distinguishes Firecrawl responses from target-page responses; `providerCode` contains a numeric Workers AI code when available. `ai_enrichment_deferred` records daily quota deferrals. Queue delivery attempts and application processing attempts are separate counters.

Logs intentionally exclude raw exception messages and stack traces, URLs, credentials, user IDs, page contents, and AI responses. Unclassified errors therefore show a safe error type and phase rather than their raw cause; use additional approved diagnostics if that is insufficient. Model-response length and fence presence are logged for invalid JSON without storing the response itself.

## Admin dashboard

The read-only `/admin` page shows aggregate AI queue status and daily usage. Set a strong random `ADMIN_PASSWORD` (at least 16 characters) as a Worker secret using `bunx wrangler secret put ADMIN_PASSWORD` for development or `bunx wrangler secret put ADMIN_PASSWORD --env production` for production. Sign in with username `admin` and that password. Access is disabled if the secret or admin login rate limiter is missing. Use HTTPS for deployed access. Rotating the secret invalidates the old password; browser Basic Authentication credentials can remain cached until the browser is closed.

Each user may reserve up to 15 AI attempts per UTC day; the application-wide limit still applies. Tasks remain pending when either limit is reached. The migration adds per-user counts and database triggers that keep the existing aggregate counter in sync. Existing aggregate usage is preserved, but per-user counts start at zero when the migration is applied. Apply the migration before deploying the Worker.

## Background issue procedure

The scrape and enrichment DLQs have consumers that save a receipt to `dead_letter_receipts` and acknowledge the message only after D1 succeeds. A repeated delivery is deduplicated by queue and message ID. A receipt contains the queue message ID, task type, link ID, receipt/review timestamps, and a one-way fingerprint of the job identity; it does not contain message payloads, URLs, owner IDs, page contents, or credentials. Records remain in D1 until removed by an administrator. A missing or malformed job identity is retained as unverified. DLQ storage errors are logged as `dead_letter_record_failed` and retried after 15 minutes, subject to the queue's configured retention and retry limits; a prolonged D1 outage can still cause loss after expiry.

1. Open `/admin` and review unreviewed dead-letter receipts, failed tasks, repeatedly failing tasks, and tasks ready for at least 30 minutes. Initial tasks lack a task-creation timestamp: their link creation time is only an approximation and can make a task appear older than it is. Active leases and future retry times are excluded from the ready-but-waiting list.
2. A DLQ receipt is historical. Its current status and reason appear only if the stored job fingerprint matches the current task; a deleted, replaced, or unidentifiable task is marked unverified. DLQ messages do not include the underlying error. Search Workers Logs using the task type and link ID, and check the current task state before acting.
3. Fix the cause first. Do not blindly replay a DLQ message: cron may have completed or retried the task. If a failed task still needs a retry, an authenticated owner can use the existing `POST /api/links/:id/retry/:stage` endpoint. Mark the receipt reviewed after investigation; this does not change or retry the task.
4. If D1 is unavailable, the dashboard and receipt storage can also be unavailable. Inspect the DLQs in Cloudflare before their message-retention period expires. The DLQ consumers have a 15-minute retry delay and a maximum of 100 retries, but neither extends queue retention. There are no automatic notifications.

Deploy the D1 migration before deploying the Worker that consumes the DLQs; until then the old Worker must not be attached as their consumer. Verify existing DLQ contents and the production migration state before deployment.

## Checks and deployment

```sh
bun test                 # uses temporary Miniflare D1 databases
bun run lint
bunx tsc --noEmit
bun run db:generate      # generate a migration
bun run db:migrate:prod  # apply migrations to remote production D1
bun run dryrun:prod      # build and check the production Worker
bun run deploy:prod      # build and deploy to production
```

Before deploying, create the R2 bucket and queues specified in `wrangler.jsonc`, configure the required Clerk and Firecrawl keys, and apply pending D1 migrations. Production logs are in Cloudflare Workers Observability; live logs: `bunx wrangler tail --env production`.

## License

This project is available under the [MIT License](LICENSE).
