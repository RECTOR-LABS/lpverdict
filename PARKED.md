# PARKED — 2026-12-25

Hackathon lost; announcement published. Site stays live as portfolio at lpverdict.rectorspace.com.

Stopped: nothing to stop — on-demand only (no vercel.json schedules; no walk process running). No local processes were running.

Restore: no deployment change was made; nothing to restore.

## API gate — 2026-12-25

`src/middleware.ts` returns 410 Gone with `{"status":"parked","reason":"project parked — hackathon wind-down 2026-12-25"}` for every `/api/*` request before any route handler, provider, KV, or store call runs. Page routes, static assets, and `_next/*` are unaffected and keep the existing CSP middleware behavior. Server-rendered `/replay/[snapshotId]` and `/evidence/[snapshotId]` pages fetch via `fetchSelf`, so on 410 they degrade to `ReceiptUnavailableState` instead of crashing.

Un-parking: set `API_PARKED=0` in the deployment environment (unset or any other value = parked) and redeploy. The gate is hard-coded on by default; the override is the only switch — no code change needed.
