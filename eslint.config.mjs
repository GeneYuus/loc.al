import { defineConfig } from "eslint/config";
import next from "eslint-config-next";

export default defineConfig([
  {
    ignores: [
      ".next/**",
      ".next-build/**",
      ".loc-al-demo/**",
      "dist-runtime/**",
      "docker/**",
      "extension/**",
      "scripts/**",
      "node_modules/**",
      "next-env.d.ts",
    ],
  },
  {
    extends: [...next],
  },
]);
