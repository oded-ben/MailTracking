// Scheduled work: the "not opened" sweep, the daily digest, and the weekly
// CSV backup (plus the CSV builder the export endpoint shares).
import { cfg, TTL, RETENTION_DAYS } from "./config.js";
import { redis, updateMsg, loadAllRows, isAddinEnabled } from "./store.js";
import { sourceOf } from "./classify.js";
import { sendMail, header, fmt } from "./notify.js";

// "still not opened after N hours" sweep, plus (in DIGEST_MODE) draining the
// queued open/burst events into one daily email. Safe to run repeatedly.
// Extra "still not opened" reminders for messages starred as Important.
const FOLLOWUP_DAYS = [3, 7];

export async function runSweep() {
  const c = cfg();
  const now = Date.now();
  const cutoff = now - c.UNOPENED_HOURS * 3600000;

  const r = redis();
  // Only look at messages that crossed the "unopened" line recently. The cron
  // runs daily, so a look-back a little over the longest follow-up (7 days)
  // tolerates missed runs while keeping the sweep's cost flat now that
  // records live for months.
  const SWEEP_LOOKBACK_MS = 9 * 86400000;
  const ids = await r.zrange("msgs", cutoff - SWEEP_LOOKBACK_MS, cutoff, { byScore: true });
  const records = ids.length ? await r.mget(...ids.map((id) => `msg:${id}`)) : [];
  const outlookOn = await isAddinEnabled();
  const newlyUnopened = [];
  const followups = [];
  let failed = 0;
  // Flags are only written once the email that reports them has actually gone
  // out; a failed send leaves them unset so tomorrow's run tries again.
  // Written under the message lock onto a fresh read, so an open (or a snooze
  // click) that lands meanwhile is never overwritten.
  const applyFlags = (id, set) =>
    updateMsg(id, (fresh) => {
      Object.assign(fresh, set);
    });
  const digestFlags = []; // DIGEST_MODE: applied after the digest is sent

  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const m = records[i];
    if (!m) {
      await r.zrem("msgs", id);
      continue;
    }
    if (m.firstOpenAt || m.snoozed) continue;
    // Silent mode: no reminders for Outlook mail while the switch is OFF. The
    // flags stay untouched, so these get their nudge after it is switched back on.
    if (!outlookOn && sourceOf(id) !== "gmail") continue;

    const set = {};
    if (!m.notifiedUnopened) {
      if (c.DIGEST_MODE) {
        set.notifiedUnopened = true;
        newlyUnopened.push(m);
      } else {
        const ok = await sendMail(
          `Not opened (${c.UNOPENED_HOURS}h): ${m.subject}`,
          header(m) +
            `Sent ${fmt(m.createdAt, c.TZ)} — still no open after ${c.UNOPENED_HOURS} h.\n` +
            `(If the recipient blocks remote images you may never see an open.)`,
          [m.account]
        );
        if (ok) {
          set.notifiedUnopened = true;
          newlyUnopened.push(m);
        } else failed++;
      }
    }

    if (m.important) {
      const age = now - m.createdAt;
      const sent = m.followups || [];
      const due = FOLLOWUP_DAYS.filter((d) => age >= d * 86400000 && !sent.includes(d));
      if (due.length) {
        // One reminder per run, for the latest due step - a cron that was
        // skipped for days shouldn't fire the 3-day AND the 7-day nudge at once.
        const days = due[due.length - 1];
        let ok = true;
        if (!c.DIGEST_MODE) {
          ok = await sendMail(
            `Still not opened (${days} days): ${m.subject}`,
            header(m) +
              `Sent ${fmt(m.createdAt, c.TZ)} — marked Important and still no open after ${days} days.\n` +
              `Might be time for a follow-up.`,
            [m.account]
          );
        }
        if (ok) {
          set.followups = [...sent, ...due];
          followups.push({ m, days });
        } else failed++;
      }
    }
    if (Object.keys(set).length) {
      if (c.DIGEST_MODE) digestFlags.push([id, set]);
      else await applyFlags(id, set);
    }
  }
  // drop index entries older than the record TTL
  await r.zremrangebyscore("msgs", 0, now - TTL * 1000);

  if (!c.DIGEST_MODE) {
    return { candidates: ids.length, sent: newlyUnopened.length, followups: followups.length, failed, digest: false };
  }

  const digest = await sendDigest(c, newlyUnopened, followups);
  if (digest === "sent") {
    for (const [id, set] of digestFlags) await applyFlags(id, set);
  }
  return {
    candidates: ids.length,
    sent: digest === "sent" ? 1 : 0,
    followups: followups.length,
    failed: digest === "failed" ? 1 : 0,
    digest: true,
  };
}

// Returns "sent", "empty" (quiet day) or "failed". On failure the queued
// events stay queued for the next run instead of being thrown away.
async function sendDigest(c, newlyUnopened, followups = []) {
  const r = redis();
  const raw = await r.lrange("digest:queue", 0, -1);
  const events = raw
    .map((x) => (typeof x === "string" ? safeParse(x) : x))
    .filter(Boolean);

  if (events.length === 0 && newlyUnopened.length === 0 && followups.length === 0) return "empty";

  let body = `MailTracking daily digest — ${fmt(Date.now(), c.TZ)}\n\n`;
  if (events.length) {
    body += `--- Opens (${events.length}) ---\n\n` + events.map((e) => e.text).join("\n\n") + "\n\n";
  }
  if (newlyUnopened.length) {
    body +=
      `--- Still not opened after ${c.UNOPENED_HOURS}h (${newlyUnopened.length}) ---\n\n` +
      newlyUnopened.map((m) => `"${m.subject}"  to: ${m.to}`).join("\n") +
      "\n";
  }
  if (followups.length) {
    body +=
      `\n--- Important, still not opened (${followups.length}) ---\n\n` +
      followups.map((f) => `"${f.m.subject}"  to: ${f.m.to}  (${f.days} days)`).join("\n") +
      "\n";
  }
  const ok = await sendMail(
    `MailTracking digest: ${events.length} opened, ${newlyUnopened.length} still unopened`,
    body
  );
  if (!ok) return "failed";
  // Remove only the events this digest included: anything queued while it
  // was being built stays for tomorrow (a plain DEL would drop it).
  if (raw.length) await r.ltrim("digest:queue", raw.length, -1);
  return "sent";
}

function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

// subject/account/to all originate from /register, which anyone holding
// ADDIN_KEY can call. Excel/Sheets treats a field starting with =, +, -, @,
// tab, or CR as a formula when the CSV is opened (CSV/formula injection,
// OWASP-documented) - a crafted subject like `=HYPERLINK(...)` would execute
// as a formula for whoever opens the export. Prefixing with a single quote
// is the standard mitigation: spreadsheet apps then treat it as literal text.
function csvField(v) {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildCsv(rows, tz) {
  const lines = [["Sent", "Subject", "From", "To", "OpenCount", "FirstOpen", "Snoozed", "Important", "Status"].join(",")];
  for (const m of rows) {
    const human = (m.opens || []).filter((o) => !o.bot);
    const status = human.length ? "opened" : (m.opens || []).length ? "scanner-only" : "not opened";
    lines.push(
      [
        csvField(fmt(m.createdAt, tz)),
        csvField(m.subject),
        csvField(m.account || ""),
        csvField(m.to),
        human.length,
        m.firstOpenAt ? csvField(fmt(m.firstOpenAt, tz)) : "",
        m.snoozed ? "yes" : "no",
        m.important ? "yes" : "no",
        status,
      ].join(",")
    );
  }
  return lines.join("\n") + "\n";
}

// Weekly safety copy of the whole table, emailed as a CSV attachment. Runs
// from the daily cron on Sundays (in TRACKER_TZ); `force` skips the weekday and
// once-a-week guard for manual runs.
export async function maybeSendBackup(force = false) {
  const c = cfg();
  if (!force) {
    let day = "";
    try {
      day = new Date().toLocaleDateString("en-US", { weekday: "short", timeZone: c.TZ });
    } catch {
      day = "";
    }
    if (day !== "Sun") return { backup: "skipped (not Sunday)" };
    // Guard against a manual run + the scheduled run on the same Sunday.
    const first = await redis().set("backup:sent", Date.now(), { nx: true, ex: 5 * 86400 });
    if (!first) return { backup: "skipped (already sent this week)" };
  }
  if (!process.env.RESEND_API_KEY || !c.NOTIFY_TO) return { backup: "skipped (email not configured)" };
  const rows = await loadAllRows();
  const stamp = new Date().toISOString().slice(0, 10);
  const ok = await sendMail(
    `Weekly backup (${rows.length} emails)`,
    `Attached: every tracked email currently stored (${rows.length}), as of ${fmt(Date.now(), c.TZ)}.\n` +
      `Records are kept ${RETENTION_DAYS} days; this is your safety copy.`,
    [],
    [{ filename: `mailtracking-${stamp}.csv`, content: Buffer.from(buildCsv(rows, c.TZ), "utf8").toString("base64") }]
  );
  if (!ok) {
    // Clear the once-a-week guard so a manual ?backup=1 run can retry.
    await redis().del("backup:sent").catch(() => {});
    return { backup: "failed (see function logs)" };
  }
  return { backup: `sent (${rows.length} rows)` };
}
