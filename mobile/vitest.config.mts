import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";

// Runs with the Mac app's vitest: `pnpm test:mobile` in the repo's folder.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: { include: ["src/**/*.test.ts"] },
});
