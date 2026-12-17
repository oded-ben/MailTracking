// GET /o/<id>.gif  — logs the open, fires alerts, always returns the pixel.
import { GIF, cfg, notify, fmt, header, securityHeaders, classifyUA, alertsAllowed, updateMsg } from "../lib/tracker.js";

export default async function handler(req, res) {
  securityHeaders(res);
  const id = String(req.query.id || "").replace(/\.gif$/i, "").slice(0, 200);

  try {
    await track(id, req.headers["user-agent"]);
  } catch {
    /* never let tracking break the image */
  }

  res.setHeader("Content-Type", "image/gif");
  res.setHeader("Content-Length", String(GIF.length));
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  res.status(200).send(GIF);
}

async function track(id, userAgent) {
  if (!id) return;
  const c = cfg();
  let alerts = [];
  // Locked read-modify-write: two hits arriving together (e.g. a scanner and
  // the real open) must not overwrite each other's open or both send "Opened".
  const m = await updateMsg(id, (m) => {
    alerts = recordHit(m, userAgent, c);
  });
  if (!m) return; // unknown id (register failed or expired)

  // Silent mode (Outlook switch OFF): the open above is recorded, the emails are not sent.
  if (alerts.length && !(await alertsAllowed(m.id || id))) return;
  for (const a of alerts) {
    const ok = await notify(a.subject, a.text, [m.account]);
    // The flag was set when the hit was recorded. If the email didn't go out,
    // clear it again so the next human open retries the alert.
    if (!ok && a.flag) {
      await updateMsg(id, (fresh) => {
        if (!fresh[a.flag]) return false;
        fresh[a.flag] = false;
      });
    }
  }
}

// Appends this hit to m.opens and sets the notified* flags. Returns the alert
// emails to send (sent by the caller, after the lock is released).
function recordHit(m, userAgent, c) {
  const now = Date.now();
  const sinceSend = now - m.createdAt;

  // Two independent signals that a hit is not a human: it arrived within the
  // first few seconds (a gateway pre-fetching the message), or its User-Agent
  // is a known scanner/bot. Only the User-Agent string is kept, never the IP.
  const client = classifyUA(userAgent);
  const isBot = sinceSend < c.IGNORE_FIRST_SECONDS * 1000 || client.bot;

  m.opens = m.opens || [];
  m.opens.push({ t: now, bot: isBot, k: client.kind, ua: String(userAgent || "").slice(0, 120) });
  if (m.opens.length > 300) m.opens = m.opens.slice(-300);
  const human = m.opens.filter((o) => !o.bot);

  const alerts = [];
  if (!isBot && !m.firstOpenAt) m.firstOpenAt = now;

  if (!isBot && !m.notifiedFirst && human.length >= 1) {
    m.notifiedFirst = true;
    alerts.push({
      flag: "notifiedFirst",
      subject: `Opened: ${m.subject}`,
      text:
        header(m) +
        `First opened ${fmt(now, c.TZ)}\n` +
        `= ${Math.round(sinceSend / 60000)} min after you sent it.`,
    });
  } else if (!isBot && m.notifiedFirst) {
    const win = c.BURST_WINDOW_MIN * 60000;
    const recent = human.filter((o) => now - o.t <= win).length;
    if (!m.notifiedBurst && recent >= c.BURST_COUNT) {
      m.notifiedBurst = true;
      alerts.push({
        flag: "notifiedBurst",
        subject: `Opened ${recent}x: ${m.subject}`,
        text:
          header(m) +
          `${recent} opens in the last ${c.BURST_WINDOW_MIN} min (total ${human.length}).\n` +
          `Could be active re-reading or forwarding — or a mail scanner in a loop.`,
      });
    }
    if (c.NOTIFY_EVERY_OPEN) {
      alerts.push({
        subject: `Re-opened (#${human.length}): ${m.subject}`,
        text: header(m) + `Opened again ${fmt(now, c.TZ)}.`,
      });
    }
  }

  return alerts;
}
