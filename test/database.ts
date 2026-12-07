import { afterEach, beforeEach } from "bun:test";
import type { D1Database } from "@cloudflare/workers-types";
import { migrate } from "drizzle-orm/d1/migrator";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { getDb } from "../src/server/db/db";

export function useTestDatabase() {
  let miniflare: Miniflare | undefined;
  let database: D1Database;

  beforeEach(async () => {
    miniflare = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: "export default { fetch() { return new Response('test'); } }",
        d1Databases: ["DB"],
        compatibilityDate: "2026-12-05",
      }),
    );
    try {
      database = (await miniflare.getD1Database("DB")) as unknown as D1Database;
      await migrate(getDb(database), {
        migrationsFolder: `${import.meta.dir}/../src/server/db/migrations`,
      });
    } catch (error) {
      await miniflare.dispose();
      miniflare = undefined;
      throw error;
    }
  });

  afterEach(async () => {
    await miniflare?.dispose();
    miniflare = undefined;
  });

  return {
    get database() {
      return database;
    },
  };
}
