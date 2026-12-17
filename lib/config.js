// Settings read from environment variables.

// How long each record is kept (RETENTION_DAYS, default 180). Follow-ups to
// investors etc. run for months, so the old 45 days dropped rows too early.
export const RETENTION_DAYS = Math.max(1, Number(process.env.RETENTION_DAYS || 180));
export const TTL = 60 * 60 * 24 * RETENTION_DAYS;

// --- Secrets -------------------------------------------------------------------
// Each job has its own secret, so one leaking doesn't expose the rest:
//   DASHBOARD_PASSWORD  what you type at /login
//   SESSION_SECRET      signs the session cookie (rotate it to log out everywhere)
//   ADMIN_KEY           X-Track-Key for scripted snooze/star/delete/switch calls,
//                       and ?k= for a manual /api/cron run
//   GMAIL_KEY           the Gmail extension's key: may only register gmail- ids
//   ADDIN_KEY           the Office add-in's public key: may only register addin- ids
//   CRON_SECRET         set by Vercel for its own cron calls
// Until the new ones are set, each falls back to the old all-purpose
// SHARED_SECRET, so deploying this changes nothing by itself.
export function secret(name) {
  return process.env[name] || process.env.SHARED_SECRET || "";
}

export function cfg() {
  return {
    NOTIFY_TO: process.env.NOTIFY_TO,
    NOTIFY_FROM: process.env.NOTIFY_FROM || "Email Tracker <onboarding@resend.dev>",
    UNOPENED_HOURS: Number(process.env.UNOPENED_HOURS || 24),
    BURST_WINDOW_MIN: Number(process.env.BURST_WINDOW_MIN || 30),
    BURST_COUNT: Number(process.env.BURST_COUNT || 3),
    IGNORE_FIRST_SECONDS: Number(process.env.IGNORE_FIRST_SECONDS || 15),
    STALE_DAYS: Number(process.env.STALE_DAYS || 7),
    NOTIFY_EVERY_OPEN: String(process.env.NOTIFY_EVERY_OPEN || "0") === "1",
    DIGEST_MODE: String(process.env.DIGEST_MODE || "0") === "1",
    NOTIFY_SENDER_TOO: String(process.env.NOTIFY_SENDER_TOO || "0") === "1",
    TZ: process.env.TRACKER_TZ || process.env.TZ || "UTC",
  };
}
