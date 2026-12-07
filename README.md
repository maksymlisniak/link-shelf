# Link Shelf

A small app for saving, browsing, sharing, and deleting links. It fetches page metadata when available and uses the hostname when it cannot read the page.

Built with Astro, React, TypeScript, Tailwind CSS, daisyUI, Hono, Cloudflare Workers, D1, Queues and R2, Firecrawl, Drizzle ORM, and Zod.

## Local development

Requires Bun and Node.js 22.23.4 or newer.

Set `FIRECRAWL_API_KEY` in `.dev.vars` for background page scraping. Local Wrangler uses local D1, Queues and R2; the Firecrawl request itself uses the external service.

```sh
bun install
bun run build:client
bun run db:migrate:dev
bun run --bun astro dev --background
bun run worker
```

Open <http://localhost:4321>. Astro proxies `/api` to the Worker on port 8787. Stop the Worker with `Ctrl+C`; manage Astro with:

```sh
bun run --bun astro dev status
bun run --bun astro dev logs
bun run --bun astro dev stop
```

## Background scraping

Saved links are queued for Firecrawl to extract page metadata and Markdown. Metadata and scraping status are stored in D1; Markdown is stored in a private R2 bucket. Temporary failures are retried automatically with increasing delays, and a scheduled task recovers pending jobs and cleans up unused R2 objects. The D1-backed limiter defaults to 2 concurrent Firecrawl requests and 10 requests per minute; configure `FIRECRAWL_MAX_CONCURRENCY` and `FIRECRAWL_REQUESTS_PER_MINUTE` in `wrangler.jsonc`. These limits apply per D1 database, so other environments or applications sharing the same Firecrawl team must be budgeted separately.

After scraping, a separate enrichment queue triggers Workers AI to generate a summary, key points and tags, reusing the user's existing tags where appropriate. D1 tracks pending work; scheduled recovery requeues missed jobs and jobs deferred until the next UTC day. Transient errors are retried up to five times. Each request includes at most 12,000 characters of Markdown. `AI_DAILY_REQUEST_LIMIT` in `wrangler.jsonc` limits attempts per UTC day per D1 database (default 5). Workers AI usage is shared across the Cloudflare account; this application-level request limit does not guarantee that the account stays within the free allowance.

Wrangler does not run cron schedules automatically during local development. To recover deferred jobs locally, open `/cdn-cgi/local/explorer` on the Worker and invoke its Cron Trigger after the job becomes eligible.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Worker health check |
| `GET` | `/api/links?page=1&limit=20` | List links; maximum limit is 100 |
| `GET` | `/api/links/export` | Download up to 10,000 saved links as bookmarks HTML |
| `POST` | `/api/links` | Save a link; JSON body: `{"url":"https://example.com"}` |
| `DELETE` | `/api/links/:id` | Delete a link |

Link endpoints require a Clerk session token. Links are private to the authenticated user. The server fetches submitted URLs to extract metadata.

Saving links is limited to 10 attempts per user per 60 seconds; Cloudflare enforces this approximately per location and returns `429` when the limit is exceeded. Request bodies are limited to 8 KB (`413` if exceeded), and URLs to 2048 characters (`400` if exceeded).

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

Production Worker logs are available in Cloudflare under **Workers & Pages → link-shelf-production → Observability**. Live logs: `bunx wrangler tail --env production`.

Before deploying scraping, create the production R2 bucket and queues named in `wrangler.jsonc`, set `FIRECRAWL_API_KEY` as a Worker secret, and apply the D1 migration. Configure and monitor the dead-letter queue for failed messages.
