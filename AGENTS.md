# Agent guidelines

- Use Bun and the commands in `package.json` and `README.md`. Start Astro with `bun run --bun astro dev --background`; manage it with `astro dev status`, `logs`, and `stop`. The Worker serves `dist`, so rebuild the client when verifying it through Wrangler.
- Keep modules focused and interfaces small. Extract distinct UI sections into components; use Astro for static content and React where client state or interaction requires it. Use DaisyUI theme tokens and Lucide icons; check responsive, light, dark, and system-theme states.
- Protect link operations with verified Clerk identity and scope link queries to the current user. Keep secrets out of the repository, logs, and client code.
- Generate Drizzle migrations for schema changes. Test against an isolated D1 database and preserve existing data. Check production data and deployment order before applying remote migrations; CI/CD deploys from `main`.
- Run tests relevant to the change, `bun run lint`, and `bunx tsc --noEmit`; build the client for UI or deployment changes. Report checks that could not be run.
- Consult Astro's guides when changing [routing or middleware](https://docs.astro.build/en/guides/routing/), [Astro components](https://docs.astro.build/en/basics/astro-components/), [framework components](https://docs.astro.build/en/guides/framework-components/), [content collections](https://docs.astro.build/en/guides/content-collections/), [styling](https://docs.astro.build/en/guides/styling/), or [internationalization](https://docs.astro.build/en/guides/internationalization/).
