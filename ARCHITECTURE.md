# Saved Curiosity: Technical Architecture

This document explains the project and follows a link from saving through background processing. It describes the repository's code and configuration as of December 9, 2026; the actual Cloudflare deployment may have changed. The code and `wrangler.jsonc` are the source of truth for implementation details.

## 1. The project in one paragraph

**Saved Curiosity** is a personal link library. A user saves a URL; the application then fetches page details and content in the background and generates a summary, key points, and tags. Users can search, delete, share, and export their links. Saving a URL does not wait for the external site: details appear later when background processing finishes.

The central idea is: **D1 stores links and job state; queues deliver messages to consumers; a scheduled task recovers work that has not finished.**

```mermaid
flowchart LR
    User["User in browser"] --> UI["Astro + React"]
    User --> Clerk["Clerk: sign-in"]
    UI -->|"HTTP API + token"| Worker["Cloudflare Worker / Hono"]
    Worker --> D1[("D1: links and job state")]
    Worker --> SQ["Scrape queue"]
    SQ -->|"message"| Worker
    Worker -->|"page metadata"| Site["External page"]
    Worker -->|"page content"| Firecrawl["Firecrawl"]
    Worker --> R2[("R2: Markdown content")]
    Worker --> AQ["AI queue"]
    AQ -->|"message"| Worker
    Worker --> AI["Cloudflare Workers AI"]
    Cron["Cron: every 5 minutes"] --> Worker
    Worker --> DLQ["Dead-letter queues"]
    DLQ --> Worker
    Worker --> Admin["/admin: diagnostics"]
```

An arrow from a queue or cron to the Worker means another invocation of **the same Worker code**, not a separate server running continuously. Firecrawl and Workers AI are different services: Firecrawl obtains page content; Workers AI analyzes text.

## 2. Components

| Component | Purpose | Starting point |
| --- | --- | --- |
| Astro | Builds the site's pages and static files. | [`src/client/pages/`](./src/client/pages/) |
| React | Handles the interactive library, forms, search, and card updates. | [`src/client/components/`](./src/client/components/) |
| Clerk | Manages sign-in and issues session tokens. | [`src/server/middlewares/auth.ts`](./src/server/middlewares/auth.ts) |
| Hono on Cloudflare Workers | Serves the API and admin page; the same Worker consumes queues and runs on a schedule. | [`src/server/index.ts`](./src/server/index.ts) |
| D1 | SQLite database for links, results, statuses, counters, and operational records. | [`src/server/db/schema.ts`](./src/server/db/schema.ts) |
| Cloudflare Queues | Delivers background page preparation and AI jobs. | [`wrangler.jsonc`](./wrangler.jsonc) |
| R2 | Stores the Markdown content fetched from pages. | [`src/server/scraping/service.ts`](./src/server/scraping/service.ts) |
| Firecrawl | Fetches and converts external page content to Markdown. | [`src/server/scraping/firecrawl.ts`](./src/server/scraping/firecrawl.ts) |
| Workers AI | Generates summaries, key points, and tags from page text. | [`src/server/enrichment/generate.ts`](./src/server/enrichment/generate.ts) |

**Environment distinction:** production has separate D1, R2, and queues. A Cloudflare `production` environment does not by itself mean Clerk uses a Production instance: the current configuration contains a Clerk Development publishable key. Secrets and actual service settings must be checked separately.

## 3. The path of a link

```mermaid
sequenceDiagram
    actor U as User
    participant UI as Browser
    participant API as Worker: HTTP API
    participant DB as D1
    participant SQ as Scrape Queue
    participant S as Worker: preparation
    participant Web as Site and Firecrawl
    participant R2 as R2
    participant AQ as AI Queue
    participant A as Worker: AI
    participant AI as Workers AI

    U->>UI: Save URL
    UI->>API: POST /api/links + Clerk token
    API->>DB: Save link and pending job
    API->>SQ: Send message
    API-->>UI: 201: link saved
    SQ->>S: Deliver job
    S->>DB: Claim job with a lease
    S->>Web: Fetch metadata and Markdown
    S->>R2: Store Markdown
    S->>DB: Save preparation result
    S->>AQ: Send AI job
    AQ->>A: Deliver job
    A->>DB: Claim job with a lease
    A->>R2: Read Markdown
    A->>DB: Reserve an attempt against quotas
    A->>AI: Request summary, key points, tags
    A->>DB: Save result
    UI->>API: Refresh link list
    API->>DB: Read the owner's data
    API-->>UI: Card with result
```

This diagram shows the usual successful path. Section 6 explains what happens on failure.

### Step 1: Save

1. React obtains a Clerk session token and calls `POST /api/links`.
2. Hono verifies the token and obtains the `userId`. The service validates the URL: HTTP and HTTPS are allowed; local hostnames and non-global literal IP addresses are rejected.
3. One D1 transaction creates the `links` row and a `link_scrapes` job in `pending` state. Until a title is available, the host is used as a placeholder.
4. The API attempts to send a message to the scrape queue and responds to the client. If the send fails, the link is already saved and cron can send the job later.

The original submitted URL remains on the link record. URL and redirect validation alone does not establish complete protection against every DNS-rebinding scenario; Firecrawl's network guarantees have not been independently established either.

Code: [`src/server/links/routes.ts`](./src/server/links/routes.ts), [`src/server/links/service.ts`](./src/server/links/service.ts), [`src/server/links/public-url.ts`](./src/server/links/public-url.ts).

### Step 2: Prepare the page — scrape

1. The scrape consumer receives a message and atomically attempts to claim the job in D1 with a 120-second **lease**. If the job is already claimed, stale, or does not belong to the specified owner, this invocation does not process it again.
2. The Worker fetches the page itself, checks each redirect, and extracts available title, description, and image metadata. It then verifies that the link and lease still exist.
3. Before calling Firecrawl, the Worker reserves capacity under the shared concurrency and rate limits. Firecrawl returns Markdown.
4. The Worker writes Markdown to R2 and saves the preparation result and object key in D1. It then creates or finds an AI job and sends a message to the AI queue.

Currently, the direct metadata request runs **before** Firecrawl. Certain failures in that request prevent the Firecrawl step, even if Firecrawl could have reached the page. The saved link remains in the library.

Code: [`src/server/scraping/service.ts`](./src/server/scraping/service.ts), [`src/server/links/metadata.ts`](./src/server/links/metadata.ts).

### Step 3: AI enrichment

1. The AI consumer receives a message and claims the D1 job with a 300-second lease.
2. The Worker reads Markdown from R2 and reserves an attempt against daily counters. The current configuration allows **50 attempts per UTC day per D1 database** and **15 per user**. Once either limit is reached, the job waits until the next UTC day.
3. Workers AI receives the beginning of the Markdown and returns a summary, key points, and tags. The application stores the result and tag relationships in D1.
4. Result writes check the current lease so a stale consumer cannot overwrite the result of a newer job owner.

An attempt is counted when reserved, before the AI call, even if the call subsequently fails. A per-user quota does not provide fair scheduling between users or guarantee waiting times.

Code: [`src/server/enrichment/service.ts`](./src/server/enrichment/service.ts), [`src/server/enrichment/dispatch.ts`](./src/server/enrichment/dispatch.ts), [`src/server/enrichment/generate.ts`](./src/server/enrichment/generate.ts).

### Step 4: Display, search, and deletion

The interface periodically refreshes the list while processing is pending. The API returns only the current user's links, preparation states, and AI results. Search uses the D1 full-text index: it matches words and word prefixes across URLs, titles, descriptions, hosts, AI results, and tags. It does not search the full Markdown or use semantic similarity.

When a link is deleted, D1 deletes the link and related rows. The R2 object key is recorded for later cleanup: D1 and R2 do not share a transaction, so the object may not disappear immediately. A provider request already in flight is not necessarily cancelled.

## 4. Data in D1 and R2

| Data | Storage | Purpose |
| --- | --- | --- |
| `links` | D1 | Original URL, owner, title, description, image, and date. |
| `link_scrapes` | D1 | Preparation state, counters, retry time, lease, and R2 Markdown key. |
| `link_enrichments` | D1 | AI job state, summary, key points, reading time, prompt version, lease, and retries. |
| `tags`, `link_tags` | D1 | User tags and their link associations. |
| `link_search` | D1 FTS | Full-text index for stored link data. |
| `ai_daily_usage`, `ai_user_daily_usage` | D1 | Global and per-user AI attempt counters by UTC day. |
| `firecrawl_reservations` | D1 | Firecrawl request rate and concurrency accounting. |
| `scrape_cleanup` | D1 | Candidate R2 objects for deletion. |
| `dead_letter_receipts` | D1 | History of messages received from a DLQ and whether they were reviewed. |
| Page Markdown | Private R2 | Scraped page text; D1 stores the object key. |

Job statuses are `pending` (waiting for processing or retry), `complete` (result saved), and `failed` (automatic processing stopped for a classified permanent error). Scrape also has `not_requested`. Retry time and lease determine whether a `pending` job is ready to run now.

## 5. Queues and cron

The project has two main queues: **scrape** and **enrichment**. Each has its own dead-letter queue (DLQ). Dev and production queue settings are defined separately in [`wrangler.jsonc`](./wrangler.jsonc).

- Production scrape is configured with batch size 1 and at most 2 concurrent consumer invocations; AI uses batch size 1 and at most 1 invocation. Main queues are configured for 3 delivery retries before the DLQ.
- A message can arrive more than once. A lease helps prevent two consumers from owning the same job simultaneously; checking the lease on writes protects state from a stale consumer.
- This is **not an exactly-once guarantee**. For example, an external service may complete a request before the Worker fails to save the result. A later attempt may repeat the external request and its cost.
- Once a temporary failure's state is saved in D1, the message is acknowledged and cron schedules the next attempt. If the consumer cannot process the message or persist its state, the queue can redeliver it.

Cron is configured to run every five minutes and performs three steps: recover scrape jobs, clean up unused R2 objects, and recover AI jobs. The steps use `finally` so a failure in one does not prevent an attempt to run the others. Each recovery pass selects up to 100 eligible jobs.

For recovery, cron first stores a **dispatch marker** in D1 and then sends the message. This reduces repeated sends of the same jobs and allows later jobs to be reached. The marker expires: if the Worker fails between recording it and sending, or the send outcome is unknown, the job can be sent later. The interval increases after repeated unsuccessful dispatch attempts. If D1 is unavailable, the marker cannot be saved and D1-based recovery cannot proceed.

## 6. Failures, retries, and DLQs

```mermaid
flowchart TD
    Start["Process job"] --> Outcome{"What happened?"}
    Outcome -->|"Success"| Done["Result saved: complete"]
    Outcome -->|"Temporary failure"| Later["Save retryAt: pending"]
    Later --> Cron["Cron sends later"]
    Cron --> Start
    Outcome -->|"Permanent failure"| Failed["failed: stop automatic retries"]
    Outcome -->|"Could not process message or save state"| QueueRetry["Queue delivery retry"]
    QueueRetry -->|"Retries exhausted"| DLQ["DLQ"]
    DLQ --> Receipt["Save receipt in D1"]
    Receipt --> Admin["Show in /admin"]
```

**Temporary failures:** the delay grows between attempts; after the initial attempts, the base retry delay is 6–7 hours per job. Supported Firecrawl `Retry-After` values can extend it. This bounds the frequency for one job, but many such jobs can still consume the shared AI quota.

**Permanent failures:** the job moves to `failed`. Examples include an unsafe redirect and certain configuration errors. This does not mean users need to manage queues; the operator can inspect the reason. Cron automatically reschedules previously exhausted jobs only when their stored reason matches a known temporary error from the reviewed earlier implementation.

**DLQ:** once the queue exhausts its delivery retries, the message enters a separate error queue. Its consumer saves a receipt in D1 with safe identifiers and a job fingerprint, then acknowledges the message. A redelivered receipt does not create a duplicate. The receipt is historical: the job may have completed, changed, or been deleted since then. There is no automatic DLQ replay.

If D1 is unavailable, a receipt cannot be stored there either. The DLQ message is retried within the configured retry and retention limits; it can expire during a long outage. The code does not configure notifications: an operator must check the admin page and logs.

## 7. Administration and security

- User routes under `/api/links` require a verified Clerk session, and link queries are scoped to the owner.
- `/admin` uses a separate `ADMIN_PASSWORD` and Basic Authentication; it is not a Clerk role. Access is disabled if the password or login rate limiter is missing. The dashboard shows job state, repeated failures, and DLQ receipts; its permitted write action marks a receipt as reviewed.
- The application limits save attempts and incoming request size. Metadata, Firecrawl responses, and stored content reads also have size limits.
- Structured logs contain the category, stage, link ID, and recovery action. The code deliberately excludes URLs, page contents, credentials, and full AI responses from these logs.
- Do not store real keys or passwords in this document or Git. Environment variables and setup examples are listed in the [README](./README.md).

## 8. Local development and deployment

In local development, Astro serves the interface and proxies `/api` to the local Worker. Wrangler uses local D1, Queues, and R2; Firecrawl and Workers AI remain external services. Cron does not run automatically locally: invoke it manually through the local Wrangler explorer.

For deployment, Astro first builds static files into `dist`; Wrangler then deploys the Worker with those assets and production bindings. Schema changes use Drizzle migrations. **Check and apply a compatible D1 migration before deploying code that expects the new schema.** Commands and details are in [README: Local development](./README.md#local-development) and [Checks and deployment](./README.md#checks-and-deployment).

The working directory, GitHub `main`, and deployed Worker can contain different versions. Compare all three before the next deployment; directly deploying local code does not update GitHub.

## 9. Where to look

| Question | Starting point |
| --- | --- |
| Which HTTP routes and background handlers exist? | [`src/server/index.ts`](./src/server/index.ts) |
| How is a link saved or deleted? | [`src/server/links/routes.ts`](./src/server/links/routes.ts), [`src/server/links/service.ts`](./src/server/links/service.ts) |
| Why wasn't a page fetched? | [`src/server/scraping/service.ts`](./src/server/scraping/service.ts), [`src/server/links/metadata.ts`](./src/server/links/metadata.ts) |
| Why is a summary missing? | [`src/server/enrichment/service.ts`](./src/server/enrichment/service.ts), [`src/server/enrichment/errors.ts`](./src/server/enrichment/errors.ts) |
| Where are job states, timers, and fields defined? | [`src/server/db/schema.ts`](./src/server/db/schema.ts), [`src/server/retry.ts`](./src/server/retry.ts) |
| What happens to lost or problematic jobs? | [`src/server/background/`](./src/server/background/), [`src/server/admin/issues.ts`](./src/server/admin/issues.ts) |
| Which resources and limits are configured? | [`wrangler.jsonc`](./wrangler.jsonc), [README: Application limits](./README.md#application-limits) |
| How should background processing be changed reliably? | [`RELIABILITY.md`](./RELIABILITY.md) |

When the processing flow, job state, limits, or data ownership changes, update the relevant section of this document with the code.
