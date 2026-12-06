import path from "node:path";

/**
 * Absolute path of a ratified/gate-written config file under `<repo>/config/`.
 *
 * Resolved against `process.cwd()` (never the ESM module directory, which is
 * undefined under Turbopack's chunk evaluation and would crash `next build`'s
 * page-data collection). Every runtime context — `next build`,
 * `next start`, Vercel serverless, vitest — runs from the project root.
 */
export function configFilePath(name: string): string {
  return path.resolve(process.cwd(), "config", name);
}
