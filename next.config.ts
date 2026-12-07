import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The whirlpools-core native loader resolves its .wasm via `__dirname`; if
  // Turbopack bundles it, the rewritten path breaks page-data collection.
  // Keep it external so the real node_modules copy loads at runtime.
  serverExternalPackages: ["@orca-so/whirlpools-core", "@libsql/client"],
  // The route handlers below reach the econ/arms config readers, which read
  // `config/*.json` at RUNTIME (cwd-relative). Without tracing, Vercel's
  // serverless bundle omits those files and every request would throw.
  outputFileTracingIncludes: {
    "/api/verdict": ["./config/**"],
    "/api/verdict/[snapshotId]": ["./config/**"],
    "/api/inspect": ["./config/**"],
    "/api/demo-candidate": ["./config/**"],
    "/api/request-exit": ["./config/**"],
    "/api/evidence/[snapshotId]": ["./config/**"],
  },
};

export default nextConfig;
