import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: { tsconfigPaths: true },
  // tsconfig keeps jsx: preserve for Next, which would leave JSX untransformed.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    environment: "node",
    globals: true,
    setupFiles: ["src/test-support/request-host.ts"],
    include: ["src/**/*.test.ts"],
  },
})
