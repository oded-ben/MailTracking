// POST /register  — called by the Outlook macro, the Gmail extension, or the
// Office Add-in on send. Header: X-Track-Key, either GMAIL_KEY (extension -
// kept reasonably private) or ADDIN_KEY (the Office Add-in's
// commands.js is served publicly, so its key is deliberately low-privilege:
// leaking it only allows creating junk register entries, nothing else).
import crypto from "node:crypto";
import { redis, TTL, safeEqual, securityHeaders, sourceOf, isAddinEnabled, clientIp, rateLimit, updateMsg, readJsonBody } from "../lib/tracker.js";

// Truncate (never reject) so an oversized payload can't bloat storage, while
// a legitimately long subject/recipient list still gets through unharmed.
const cap = (s, n) => String(s ?? "").slice(0, n);

// add-in / Gmail ids look like "addin-<base36>-<random>"; the retired macro
// used timestamp-style ids. Anything outside this charset is rejected.
const ID_RE = /^[A-Za-z0-9._-]{1,100}$/;

const REGISTER_LIMIT_PER_HOUR = Math.max(1, Number(process.env.REGISTER_LIMIT_PER_HOUR || 200));

// The same send gets registered more than once, within about a second:
// the admin-deployed Office Add-in also runs inside Classic Outlook (its
// script-only runtime), so every Classic send is tracked by BOTH the VBA
// macro and the add-in. Confirmed from the dashboard: each duplicate pair is
// one 2026...-style (macro) id plus one addin-... id. Treat registrations for
// the same subject and the same recipient addresses within a short window as
// one message. Small window on purpose - long enough to catch the pair, short
// enough not to merge two genuinely separate sends of the same subject.
const DEDUP_WINDOW_MS = 10000;

// The two trackers describe the SAME send differently, so don't compare raw
// strings: the macro reports account "(default account)" (it can't resolve
// one on a default Exchange account) while the add-in reports the real
// address, and recipient strings differ in trailing "; " and display-name
// formatting. For recipients inside your own Exchange organisation the macro
// can even report an internal X.500 path (/O=EXCHANGELABS/...) instead of an
// email address, so addresses can't be compared at all in that case. Compare
// subject and the SET of recipients, keyed by display name when one is present
// (identical in both trackers) and by email address otherwise (Gmail, bare
// addresses).
const normText = (s) => String(s ?? "").trim().toLowerCase();
const recipientSet = (to) => {
  const keys = [];
  for (const tok of String(to ?? "").split(";")) {
    const t = tok.trim();
    if (!t) continue;
    const m = t.match(/^(.*?)\s*<([^>]*)>\s*$/);
    if (m) {
      const name = m[1].replace(/^["']+|["']+$/g, "").trim().toLowerCase();
      keys.push(name && !name.includes("@") ? name : m[2].trim().toLowerCase());
    } else {
      const emails = t.toLowerCase().match(/[^\s<>;,"']+@[^\s<>;,"']+/g);
      keys.push(...(emails || [t.toLowerCase()]));
    }
  }
  return [...new Set(keys)].sort().join(",");
};
const isGenericAccount = (a) => {
  const v = normText(a);
  return v === "" || v === "(default account)" || v === "gmail";
};

// Atomic claim instead of "scan recent rows, then write": both trackers can
// register within the same instant, and a check-then-write would let both
// through. SET NX with a short expiry makes exactly one of them the winner;
// the other gets the winner's id back. Returns null if we're the first.
async function claimOrFindDuplicate(r, rec) {
  const fingerprint = crypto
    .createHash("sha1")
    .update(normText(rec.subject) + "|" + recipientSet(rec.to))
    .digest("hex");
  const claimKey = `dedup:${fingerprint}`;
  const won = await r.set(claimKey, rec.id, { nx: true, ex: Math.ceil(DEDUP_WINDOW_MS / 1000) });
  if (won) return null;
  const winnerId = await r.get(claimKey);
  if (!winnerId) return null; // claim expired between the two calls - treat as new
  // The winner may not have written its record yet (it claims first), so the
  // record can be missing; its id is still the right pixel to hand back.
  return { id: String(winnerId), record: await r.get(`msg:${winnerId}`) };
}

export default async function handler(req, res) {
  securityHeaders(res);
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  // ADDIN_KEY is public, so cap how fast any one IP can create rows (and,
  // through their pixels, trigger alert emails). Far above real sending volume.
  if (!(await rateLimit("register", clientIp(req), REGISTER_LIMIT_PER_HOUR, 3600))) {
    console.warn("[register] rate limited", { ip: clientIp(req) });
    return res.status(429).json({ error: "too many requests" });
  }
  const key = req.headers["x-track-key"] || "";
  // Each key may only create its own tracker's ids, so a leaked key can't
  // pose as the other tracker. (Before GMAIL_KEY is set, the old
  // SHARED_SECRET stands in for it and keeps its old any-id behaviour.)
  const viaGmail = !!process.env.GMAIL_KEY && safeEqual(key, process.env.GMAIL_KEY);
  const viaShared = !process.env.GMAIL_KEY && safeEqual(key, process.env.SHARED_SECRET || "");
  const viaAddin = !viaGmail && !viaShared && safeEqual(key, process.env.ADDIN_KEY || "");
  if (!viaGmail && !viaShared && !viaAddin) {
    console.warn("[register] rejected: invalid X-Track-Key", { ip: req.headers["x-forwarded-for"] });
    return res.status(403).json({ error: "forbidden" });
  }

  const b = readJsonBody(req);
  if (!b || !b.id || typeof b.id !== "string") return res.status(400).json({ error: "missing id" });
  // Ids end up in Redis keys and pixel URLs: allow only a plain, bounded
  // charset. The public ADDIN_KEY may only create add-in ids, so a leaked
  // copy of it can't impersonate the Gmail extension (or the old macro).
  if (!ID_RE.test(b.id)) return res.status(400).json({ error: "invalid id" });
  if (viaAddin && !b.id.startsWith("addin-")) return res.status(403).json({ error: "forbidden" });
  if (viaGmail && !b.id.startsWith("gmail-")) return res.status(403).json({ error: "forbidden" });

  // "Test connection" in the Gmail extension's popup: the key and id prefix were
  // accepted above, so stop before anything is stored.
  if (b.test === true) return res.status(200).json({ ok: true, test: true });

  // Outlook master switch (dashboard button). Enforced here as well as in the
  // add-in itself, because Outlook caches the add-in script and an out-of-date
  // copy never asks. With the switch off, Outlook-originated registrations
  // are dropped, so the pixel in that email matches nothing: no row, no alert.
  // Gmail (its own switch is chrome://extensions) is unaffected.
  if (sourceOf(b.id) !== "gmail" && !(await isAddinEnabled())) {
    return res.status(200).json({ ok: true, disabled: true });
  }

  const rec = {
    id: cap(b.id, 200),
    subject: cap(b.subject, 500) || "(no subject)",
    to: cap(b.to, 2000),
    account: cap(b.account, 320),
    createdAt: Date.now(),
    firstOpenAt: 0,
    opens: [],
    notifiedFirst: false,
    notifiedUnopened: false,
    notifiedBurst: false,
  };

  const r = redis();
  const proto = req.headers["x-forwarded-proto"] || "https";
  const host = req.headers["host"];

  // Per-source heartbeat for the dashboard's "has this tracker gone quiet?"
  // banner. Counts duplicates too: the point is "is this source still alive".
  // Best-effort - never let it block a registration.
  await r.set(`lastseen:${sourceOf(rec.id)}`, rec.createdAt).catch(() => {});

  const dup = await claimOrFindDuplicate(r, rec);
  if (dup) {
    // The macro registers "(default account)", the add-in the real address.
    // Whichever got there first survives, so let it pick up the real account.
    const existing = dup.record;
    if (existing && isGenericAccount(existing.account) && !isGenericAccount(rec.account)) {
      await updateMsg(dup.id, (m) => {
        if (!isGenericAccount(m.account)) return false;
        m.account = rec.account;
      });
    }
    // Don't create a second entry - hand back the *existing* message's pixel
    // URL so whichever copy of the email actually goes out still carries a
    // pixel that resolves to the one tracked row, instead of an orphaned id
    // nothing will ever match.
    return res
      .status(200)
      .json({ ok: true, duplicate: true, pixel: `${proto}://${host}/o/${encodeURIComponent(dup.id)}.gif` });
  }

  // NX: never overwrite an existing record. The id is visible to every
  // recipient (it's in the pixel URL) and ADDIN_KEY is public, so a plain SET
  // would let anyone who received the email re-register its id and wipe its
  // opens or rewrite its subject/recipients.
  const created = await r.set(`msg:${rec.id}`, rec, { ex: TTL, nx: true });
  if (!created) return res.status(409).json({ error: "id already registered" });
  await r.zadd("msgs", { score: rec.createdAt, member: rec.id });

  res
    .status(200)
    .json({ ok: true, pixel: `${proto}://${host}/o/${encodeURIComponent(rec.id)}.gif` });
}
