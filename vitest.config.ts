import path from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
  },
  oxc: {
    jsx: {
      runtime: "automatic",
    },
  },
  test: {
    env: {
      LPVERDICT_FIXTURE_DIR: path.resolve(import.meta.dirname, "fixtures"),
    },
    projects: [
      {
        test: {
          name: "unit",
          environment: "node",
          include: ["tests/**/*.{test,spec}.{ts,tsx}"],
          exclude: [...configDefaults.exclude, "tests/ui/**", "tests/e2e/**"],
        },
      },
      {
        test: {
          name: "ui",
          environment: "jsdom",
          include: ["tests/ui/**/*.{test,spec}.{ts,tsx}"],
          exclude: [...configDefaults.exclude, "tests/e2e/**"],
        },
      },
    ],
  },
});
