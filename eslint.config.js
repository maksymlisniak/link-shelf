import eslintPluginAstro from "eslint-plugin-astro";
import tseslint from "typescript-eslint";

const typescriptRules = Object.assign(
  {},
  ...tseslint.configs.recommended.map((config) => config.rules ?? {}),
);

export default [
  ...eslintPluginAstro.configs.recommended,
  {
    files: ["**/*.{astro,ts,tsx}"],
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: typescriptRules,
  },
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    languageOptions: {
      parser: tseslint.parser,
    },
  },
];
