# Cloudflare Worker version (alternative, unmaintained)

> **Unmaintained.** This port stopped tracking the Vercel version around
> September 2026. It has none of: sign-in, snooze/star/delete, the Outlook
> on/off switch, the Office add-in, rate limits, per-job secrets or the
> concurrency fixes, and still uses a single `SHARED_SECRET`. Treat it as a
> starting point, not a drop-in replacement.

The main project runs on **Vercel** (see the repo root). This folder is the same
tracker as a single Cloudflare Worker with Workers KV instead of Upstash — kept in
case you ever want to move off Vercel. It is **not needed** for the Vercel setup.

- `worker.js` — the whole thing in one file
- `wrangler.toml` — config + hourly cron

Deploy: `npm i -g wrangler`, `wrangler login`, `wrangler kv namespace create TRACK`
(paste the id into `wrangler.toml`), `wrangler secret put SHARED_SECRET`,
`wrangler secret put RESEND_API_KEY`, `wrangler deploy`.

Everything else (the Outlook macro, Resend, the caveats) is identical to the root
README.
