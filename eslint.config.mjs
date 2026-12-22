import { defineConfig } from "eslint/config";
import next from "eslint-config-next";

export default defineConfig([
  {
    ignores: [
      ".next/**",
      ".next-build/**",
      ".loc-al-demo/**",
      ".aistudio/**",
      ".tmp-*/**",
      "coverage/**",
      "dist-runtime/**",
      "docker/**",
      "extension/**",
      "gif-key/**",
      "public/**",
      "scripts/**",
      "node_modules/**",
      "next-env.d.ts",
      "tsconfig.tsbuildinfo",
    ],
  },
  {
    extends: [...next],
  },
]);
