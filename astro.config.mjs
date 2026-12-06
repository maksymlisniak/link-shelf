// @ts-check
import { defineConfig } from "astro/config";

import react from "@astrojs/react";
import sentry from "@sentry/astro/integration";

import tailwindcss from "@tailwindcss/vite";

// https://astro.build/config
export default defineConfig({
  integrations: [react(), sentry({ enabled: { client: true, server: false }, sourcemaps: { disable: true } })],
  srcDir: "./src/client",

  vite: {
    plugins: [tailwindcss()],
    server: {
      proxy: {
        "/api": {
          target: "http://localhost:8787",
        },
      },
    },
  },
});
