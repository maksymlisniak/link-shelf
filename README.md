# Link Shelf

A small app for saving, browsing, sharing, and deleting links. It fetches page metadata when available and uses the hostname when it cannot read the page.

Built with Astro, React, TypeScript, Tailwind CSS, daisyUI, Hono, Cloudflare Workers and D1, Drizzle ORM, and Zod.

## Local development

Requires Bun and Node.js 22.23.4 or newer.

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
