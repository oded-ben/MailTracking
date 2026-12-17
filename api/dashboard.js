// GET /dashboard  — searchable/sortable table of every tracked email, with a
// per-row snooze button that stops the "not opened" nudge for messages you
// don't expect (or care about) a reply to. Requires signing in at /login -
// no secret sits in this URL, so it's safe to bookmark.
import { redis, cfg, fmt, hasValidSession, securityHeaders, sourceOf, SOURCES, isAddinEnabled } from "../lib/tracker.js";

const MAX_ROWS = 500;

export default async function handler(req, res) {
  securityHeaders(res, { noStore: true, html: true });
  if (!hasValidSession(req)) {
    res.setHeader("Location", "/login");
    return res.status(302).end();
  }
  const c = cfg();

  const r = redis();
  const ids = await r.zrange("msgs", 0, -1, { rev: true });
  const shownIds = ids.slice(0, MAX_ROWS);
  // One batched read instead of a round-trip per row.
  const rows = shownIds.length ? (await r.mget(...shownIds.map((id) => `msg:${id}`))).filter(Boolean) : [];

  // Escapes all five HTML-significant characters, not just &<> - this value
  // is interpolated into both element content AND attribute values (e.g.
  // data-id="${esc(m.id)}"), and m.id/m.subject/m.to/m.account all originate
  // from /register, which anyone holding ADDIN_KEY can call. Without quote
  // escaping, a crafted id like `x" onmouseover="..." could break out of the
  // attribute and inject arbitrary HTML attributes into this page.
  const esc = (s) =>
    String(s).replace(
      /[&<>"']/g,
      (x) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[x])
    );

  let openedCount = 0;
  let snoozedCount = 0;
  let importantCount = 0;

  // Health: when did each tracker (macro / add-in / Gmail) last register a send?
  // Uses the heartbeat keys written by /register, and also the rows themselves
  // so it is accurate immediately after deploy. A silent source is the signature
  // of a broken integration (e.g. the Gmail extension losing its context).
  const lastSeen = Object.fromEntries(SOURCES.map((s) => [s, 0]));
  for (const m of rows) {
    const s = sourceOf(m.id);
    if (s in lastSeen) lastSeen[s] = Math.max(lastSeen[s], m.createdAt || 0);
  }
  await Promise.all(
    SOURCES.map(async (s) => {
      try {
        const v = Number(await r.get(`lastseen:${s}`));
        if (v > lastSeen[s]) lastSeen[s] = v;
      } catch {
        /* heartbeat is optional */
      }
    })
  );
  const SOURCE_LABEL = { macro: "Outlook macro", addin: "Outlook add-in", gmail: "Gmail extension" };
  const ago = (ts) => {
    if (!ts) return "never";
    const mins = Math.round((Date.now() - ts) / 60000);
    if (mins < 60) return `${Math.max(mins, 1)} min ago`;
    if (mins < 60 * 48) return `${Math.round(mins / 60)} h ago`;
    return `${Math.round(mins / 1440)} days ago`;
  };
  const staleMs = c.STALE_DAYS * 86400000;
  const outlookOn = await isAddinEnabled();
  // A deliberately switched-off Outlook add-in is not "silent", don't warn about it.
  const stale = SOURCES.filter((s) => Date.now() - lastSeen[s] > staleMs && !(s === "addin" && !outlookOn));
  const health =
    `<div class="health${stale.length ? " warn" : ""}">` +
    (stale.length
      ? `<strong>Heads up:</strong> no registrations from ${stale
          .map((s) => esc(SOURCE_LABEL[s]))
          .join(" or ")} in ${c.STALE_DAYS}+ days. If you have sent mail from ${
          stale.length > 1 ? "them" : "it"
        } since, tracking there may be broken.<br>`
      : "") +
    `Last send registered &mdash; ` +
    SOURCES.map((s) => `${SOURCE_LABEL[s]}: ${ago(lastSeen[s])}`).join(" &middot; ") +
    `</div>`;

  const CLIENT_LABEL = {
    gmail: "Gmail",
    apple: "Apple Mail, may be a prefetch",
    outlook: "Outlook",
    browser: "browser / webmail",
    other: "unknown client",
    scanner: "security scanner / bot",
  };
  const SOURCE_NAME = { macro: "Outlook macro", addin: "Outlook add-in", gmail: "Gmail extension" };

  const body = rows
    .map((m) => {
      const human = (m.opens || []).filter((o) => !o.bot);
      const isSnoozed = !!m.snoozed && !human.length;
      if (human.length) openedCount++;
      if (isSnoozed) snoozedCount++;
      if (m.important) importantCount++;
      // Who made the first human hit (older rows have no client info).
      const firstKind = human[0] && human[0].k;
      const via = firstKind && CLIENT_LABEL[firstKind] ? ` <small>via ${CLIENT_LABEL[firstKind]}</small>` : "";
      const status = human.length
        ? `opened ${human.length}x &mdash; first ${fmt(m.firstOpenAt, c.TZ)}${via}`
        : (m.opens || []).length
        ? `<span title="The image was loaded ${m.opens.length}x, but only by mail filters or within seconds of sending. Click the row for details.">not read</span>`
        : "not opened";
      // Open history for the click-to-expand detail row (latest 50 hits).
      const history = JSON.stringify({
        via: SOURCE_NAME[sourceOf(m.id)],
        opens: (m.opens || []).slice(-50).map((o) => ({
          t: fmt(o.t, c.TZ),
          counted: !o.bot,
          who: o.k ? CLIENT_LABEL[o.k] || o.k : "",
          ua: o.ua || "",
        })),
      });
      return (
        `<tr data-id="${esc(m.id)}" data-sent="${m.createdAt}" data-history="${esc(history)}" ` +
        `data-status="${human.length ? "opened" : "not-opened"}" data-snoozed="${isSnoozed ? 1 : 0}" data-important="${m.important ? 1 : 0}" ` +
        `class="${isSnoozed ? "snoozed" : ""}">` +
        `<td class="selcell"><input type="checkbox" class="sel" aria-label="Select this email"></td>` +
        `<td>${fmt(m.createdAt, c.TZ)}</td>` +
        `<td>${esc(m.subject)}</td>` +
        `<td>${esc(m.account || "-")}</td>` +
        `<td>${esc(m.to)}</td>` +
        `<td>${status}${isSnoozed ? " (snoozed)" : ""}</td>` +
        `<td><button class="snooze" data-id="${esc(m.id)}" data-snoozed="${isSnoozed ? 1 : 0}">` +
        `${isSnoozed ? "Un-snooze" : "Snooze"}</button> ` +
        `<button class="star${m.important ? " on" : ""}" data-id="${esc(m.id)}" data-important="${m.important ? 1 : 0}" ` +
        `title="${m.important ? "Important - extra reminders at 3 and 7 days if unopened. Click to remove." : "Mark important: get extra reminders at 3 and 7 days if still unopened."}">` +
        `${m.important ? "\u2605" : "\u2606"}</button></td>` +
        `</tr>`
      );
    })
    .join("");

  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.status(200).send(
    `<!doctype html><meta charset=utf-8>` +
      `<meta name=viewport content="width=device-width,initial-scale=1"><title>Email tracker</title>` +
      `<link rel="icon" href="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMDAgMTAwIj48dGV4dCB5PSIwLjllbSIgZm9udC1zaXplPSI5MCI+8J+TpzwvdGV4dD48L3N2Zz4=">` +
      `<style>
        body{font:14px/1.4 system-ui,sans-serif;margin:1.5rem;color:#111}
        .controls{display:flex;gap:8px;margin:0 0 12px;flex-wrap:wrap;align-items:center}
        input[type=search]{padding:6px 10px;font:inherit;flex:1;min-width:220px;box-sizing:border-box}
        table{border-collapse:collapse;width:100%}
        td,th{border:1px solid #ccc;padding:6px 10px;text-align:left;vertical-align:top}
        th{background:#f4f4f4;cursor:pointer;user-select:none;white-space:nowrap}
        th.sort-asc::after{content:" \\25B2"}
        th.sort-desc::after{content:" \\25BC"}
        tr.snoozed{opacity:.55}
        button.snooze,button.bulk{font:inherit;padding:3px 10px;cursor:pointer}
        button.bulk{color:#a30000}
        button.star{font:inherit;padding:3px 8px;cursor:pointer;background:none;border:1px solid #bbb;border-radius:3px;color:#888}
        button.star.on{color:#d49a00;border-color:#d49a00}
        button.bulk:disabled{color:#999;cursor:default}
        button.toggle{font-weight:600;border-radius:4px}
        button.toggle.on{color:#245c24;border:1px solid #b9d9b9;background:#eef6ee}
        button.toggle.off{color:#fff;border:1px solid #a30000;background:#a30000}
        td.selcell,th.selcell{width:1%;text-align:center;cursor:default}
        #tbl tbody tr[data-id]{cursor:pointer}
        tr.detail td{background:#fafafa;cursor:default}
        tr.detail ul{margin:4px 0 0;padding-left:18px}
        tr.detail li.ignored{color:#888}
        tr.detail code{font-size:12px;color:#666;word-break:break-all}
        #empty{display:none;color:#666;padding:12px 0}
        .controls a{white-space:nowrap;color:#0645ad}
        .summary{color:#444;margin:0 0 10px}
        button.filt{font:inherit;color:inherit;background:none;border:none;padding:0;cursor:pointer;text-decoration:underline dotted}
        button.filt.active{font-weight:600;color:#0645ad;text-decoration:none}
        .health{background:#eef6ee;border:1px solid #b9d9b9;border-radius:6px;padding:8px 12px;margin:0 0 12px;color:#245c24}
        .health.warn{background:#fff4e0;border-color:#f0c36d;color:#7a4b00}
        small{color:#666}
        .table-wrap{overflow-x:auto}
        table{min-width:640px}
      </style>` +
      `<h2>Tracked emails (<span id="count">${rows.length}</span>)</h2>` +
      health +
      `<div class="summary">` +
      `<button class="filt active" data-filter="all">${rows.length} tracked</button> &middot; ` +
      `<button class="filt" data-filter="opened">${openedCount} opened</button> &middot; ` +
      `<button class="filt" data-filter="not-opened">${rows.length - openedCount} not opened</button> &middot; ` +
      `<button class="filt" data-filter="snoozed">${snoozedCount} snoozed</button> &middot; ` +
      `<button class="filt" data-filter="important">${importantCount} important</button>` +
      `</div>` +
      `<div class="controls"><input type="search" id="q" placeholder="Search subject / account / recipient / status…">` +
      `<button class="bulk" id="bulkdel" disabled>Delete selected (0)</button>` +
      `<button class="bulk toggle ${outlookOn ? "on" : "off"}" id="outlooktoggle" data-on="${outlookOn ? 1 : 0}" ` +
      `title="${outlookOn ? "Outlook sends are tracked. Click to stop tracking." : "Outlook tracking is OFF: new sends are not tracked, and alert emails for earlier Outlook sends are silenced (opens are still recorded). Click to resume."}">` +
      `Outlook tracking: ${outlookOn ? "ON" : "OFF"}</button>` +
      `<a href="/api/export">Export CSV</a><a href="/logout">Log out</a></div>` +
      `<div class="table-wrap"><table id="tbl"><thead><tr>` +
      `<th class="selcell"><input type="checkbox" id="selall" aria-label="Select all shown"></th>` +
      `<th data-k="sent">Sent</th><th data-k="text">Subject</th><th data-k="text">From</th>` +
      `<th data-k="text">To</th><th data-k="text">Status</th><th></th>` +
      `</tr></thead><tbody>${body}</tbody></table></div>` +
      `<div id="empty">No rows match your search.</div>` +
      (ids.length > MAX_ROWS ? `<p class="summary">Showing the newest ${MAX_ROWS} of ${ids.length}. Export CSV has all of them.</p>` : "") +
      `<script src="/dashboard.js" defer></script>`
  );
}
