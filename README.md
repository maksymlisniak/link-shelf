# Link Shelf

Link Shelf is a small app for saving and browsing links. Add a URL and the server attempts to retrieve the page's title, description, and preview image. Links can be browsed with pagination, shared, and deleted after confirmation.

If a site responds but its metadata cannot be read, the link is still saved with the hostname as its title. A page that responds with 404 or 410 is not saved. A network failure is reported to the user.

## Technology

- **Frontend:** Astro, React, TypeScript, Tailwind CSS, daisyUI, and Lucide icons.
- **API:** Hono on Cloudflare Workers, with Zod request validation and htmlparser2 for page metadata.
- **Database:** Cloudflare D1 (SQLite), Drizzle ORM, and Drizzle Kit migrations.
- **Tooling and tests:** Bun, Wrangler, ESLint, Miniflare, React Testing Library, and Happy DOM.

## Run locally

Requirements: [Bun](https://bun.sh/) and Node.js 22.23.4 or newer, as specified in `package.json`. Run commands from the project root.

1. Install dependencies and build the client assets required by the Worker:

   ```sh
   bun install
   bun run build:client
   ```

2. Apply the migrations to the local development D1 database:

   ```sh
   bun run db:migrate:dev
   ```

   Wrangler keeps this database locally. This command does not apply migrations to the remote production database.

3. Start the Astro development server in the background:

   ```sh
   bun run --bun astro dev --background
   ```

4. In a terminal, start the Worker:

   ```sh
   bun run worker
   ```

Open the URL printed by Astro, normally <http://localhost:4321>. Astro proxies `/api` requests to the Worker at `http://localhost:8787`, so both servers need to be running. Stop the Worker with `Ctrl+C`.

Manage the background Astro server with:

```sh
bun run --bun astro dev status
bun run --bun astro dev logs
bun run --bun astro dev stop
```

## API

The API is available under `/api`:

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Check whether the Worker is responding. |
| `POST` | `/api/links` | Save a link and fetch its metadata. |
| `GET` | `/api/links?page=1&limit=20` | List links, newest first. `page` defaults to 1; `limit` defaults to 20 and is capped at 100. |
| `DELETE` | `/api/links/:id` | Delete a link by ID. |

For example, with the local Worker running:

```sh
curl -X POST http://localhost:8787/api/links \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com"}'

curl 'http://localhost:8787/api/links?page=1&limit=20'

curl -X DELETE http://localhost:8787/api/links/1
```

A successful `POST` returns the saved link with status `201`. A list response contains `items`, `page`, `limit`, and `hasMore`. A successful deletion returns `204`; an unknown ID returns `404`. Invalid input returns `400` and a JSON object with an `error` message.

The API currently has no authentication. Adding a link makes an outbound request to the supplied URL; access controls and safeguards for outbound requests are needed before exposing the service publicly.

## Tests and checks

```sh
bun test                         # all tests
bun test src/client/components/LinkShelf.test.tsx
bun run lint
bunx tsc --noEmit
```

Server tests use an isolated temporary Miniflare D1 database, apply the migrations, and dispose of the database after each test. Miniflare needs a local loopback port. Client tests use React Testing Library and Happy DOM.

## Sentry

The browser and Worker use separate Sentry projects. Set `PUBLIC_SENTRY_DSN` in `.env` for the Astro client and `SENTRY_DSN` in `.dev.vars` for the local Worker. The client DSN is embedded in the browser build; it is a public identifier, not an authentication token. Restart the dev servers after changing these files. Without a DSN, the corresponding SDK does not send events.

The Worker production DSN is configured in `wrangler.jsonc`; set `PUBLIC_SENTRY_DSN` and a release identifier in `PUBLIC_SENTRY_RELEASE` in the environment when building the production frontend. The Worker uses Cloudflare version metadata for its release. Tracing samples all local requests and 10% in production. Browser Session Replay samples 10% of sessions and captures replays for sessions with errors; Sentry's default masking is enabled. Review Sentry's data settings before using real user data.

Production source map upload is not configured. Without it, minified stack traces may be harder to read. Set up source map upload with a Sentry authentication token in your build environment; never commit the token.

## Database and deployment commands

| Command | Purpose |
| --- | --- |
| `bun run db:generate` | Generate migrations from the Drizzle schema. |
| `bun run db:migrate:dev` | Apply migrations to the local development D1 database. |
| `bun run db:migrate:prod` | Apply migrations to the remote production D1 database. |
| `bun run dryrun:prod` | Build the client and run a Wrangler deployment dry run. |
| `bun run deploy:prod` | Build and deploy to the configured production Worker. |

Production commands require appropriate Cloudflare authentication and access to the configured Worker and D1 database. Review `wrangler.jsonc` and the target environment before running them.

## Project structure

```text
src/client/                 Astro pages, React components, and styles
src/server/index.ts         Hono Worker entry point
src/server/links/           Link routes, service, and tests
src/server/db/              D1 binding, Drizzle schema, and migrations
test/                       Shared test database and DOM setup
```
