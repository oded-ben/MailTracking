// Outgoing alert email (Resend) and the digest queue.
import { cfg } from "./config.js";
import { redis } from "./store.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function isEmail(s) {
  return typeof s === "string" && EMAIL_RE.test(s.trim());
}

// extraTo: additional recipients to cc, e.g. the sending account's own address.
// Only actually used when NOTIFY_SENDER_TOO is on, and only entries that look
// like real email addresses (the "account" field can also be a display name,
// an Exchange DN, or the literal string "Gmail" when detection fails).
//
// Note: Resend's free onboarding sender (onboarding@resend.dev) can only
// deliver to the one address your Resend account was signed up with. Extra
// recipients that aren't that address - or a verified domain's recipients -
// will be silently dropped by Resend, not by this code. Verify a domain in
// Resend to actually reach a second address.
// Resolves to true only when Resend accepted the email. fetch() doesn't throw
// on a 4xx/5xx, so the status is checked explicitly and failures are logged
// (Vercel function logs) instead of vanishing. Never throws.
export async function sendMail(subject, text, extraTo = [], attachments = []) {
  const c = cfg();
  if (!process.env.RESEND_API_KEY || !c.NOTIFY_TO) return false;
  const to = [c.NOTIFY_TO];
  if (c.NOTIFY_SENDER_TOO) {
    for (const addr of extraTo) {
      const a = typeof addr === "string" ? addr.trim() : "";
      if (isEmail(a) && !to.includes(a)) to.push(a);
    }
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: c.NOTIFY_FROM,
        to,
        subject: `[MailTracking] ${subject}`,
        text,
        // Lets a shared Resend account's webhooks / logs tell tracker mail apart.
        tags: [{ name: "app", value: "mailtracking" }],
        ...(attachments.length ? { attachments } : {}),
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      console.error("[sendMail] Resend rejected the email", { status: res.status, subject, detail: detail.slice(0, 300) });
      return false;
    }
    return true;
  } catch (err) {
    console.error("[sendMail] request failed", { subject, error: String(err) });
    return false;
  }
}

// Common "subject / to / from account" block used at the top of every alert email.
export function header(m) {
  return `"${m.subject}"\nto: ${m.to}\nfrom: ${m.account || "(default account)"}\n\n`;
}

// In DIGEST_MODE, individual open/burst alerts are queued here instead of
// emailed immediately - the daily sweep drains the queue into one email.
export async function queueDigestEvent(subject, text) {
  try {
    await redis().rpush("digest:queue", { subject, text, at: Date.now() });
    return true;
  } catch (err) {
    console.error("[digest] could not queue event", { subject, error: String(err) });
    return false;
  }
}

// Single entry point every caller uses to notify: respects DIGEST_MODE so
// callers (the pixel handler) don't need to know which mode is active.
// extraTo (e.g. the sending account) is only honored in instant mode - a
// combined daily digest can span several different senders, so cc'ing each
// contributing account on the whole thing would leak their sends to each
// other; NOTIFY_SENDER_TOO is scoped to per-event alerts only.
// Resolves to true when the alert was emailed (or queued for the digest).
export async function notify(subject, text, extraTo = []) {
  if (cfg().DIGEST_MODE) return queueDigestEvent(subject, text);
  return sendMail(subject, text, extraTo);
}

export function fmt(ts, tz) {
  if (!ts) return "-";
  try {
    return new Date(ts).toLocaleString("en-GB", { timeZone: tz }) + " " + tz;
  } catch {
    return new Date(ts).toISOString();
  }
}
