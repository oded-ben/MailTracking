// GET /dashboard  — every tracked email: search, filters, sorting, a details
// panel per email, snooze/star/delete and the Outlook switch. Requires signing
// in at /login - no secret sits in this URL, so it's safe to bookmark.
// Rows are rendered here; public/dashboard.js updates them in place.
import { redis, cfg, hasValidSession, securityHeaders, sourceOf, SOURCES, isAddinEnabled } from "../lib/tracker.js";
import { esc, shortDate, span, BASE_CSS, HEAD, LOGO } from "../lib/ui.js";

const MAX_ROWS = 500;

const SOURCE_LABEL = { macro: "Outlook macro", addin: "Outlook add-in", gmail: "Gmail extension" };
const OPENED_IN = {
  gmail: "Opened in Gmail",
  apple: "Loaded by Apple Mail, may be automatic",
  outlook: "Opened in Outlook",
  browser: "Opened in a browser or webmail",
  other: "Opened in an unknown mail app",
};
const HINT = {
  none:
    "No open seen yet. If the recipient's mail app blocks images, they may have read it without it showing here.",
  maybe: "Apple Mail can load images by itself, so this may not be a real read.",
};

// What a row says about its opens. kind: open | maybe | none.
function statusOf(m, c, now) {
  const opens = m.opens || [];
  const human = opens.filter((o) => !o.bot);
  const when = (t) => (now - t < 48 * 3600000 ? `${span(now - t)} ago` : shortDate(t, c.TZ, now));
  if (!human.length) {
    const note = opens.length ? "Only automatic loads so far" : `Waiting ${span(now - m.createdAt)}`;
    return { kind: "none", chip: "Not opened", note, rank: 0 };
  }
  const last = when(human[human.length - 1].t);
  // Every counted hit came from Apple Mail, which preloads images by itself.
  if (human.every((o) => o.k === "apple")) return { kind: "maybe", chip: "Maybe opened", note: `Apple Mail, ${last}`, rank: 1 };
  return {
    kind: "open",
    chip: human.length === 1 ? "Opened once" : `Opened ${human.length} times`,
    note: human.length === 1 ? last : `Last ${last}`,
    rank: 2,
  };
}

const STAR =
  `<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke-width="2" stroke-linejoin="round">` +
  `<path d="M12 3l2.7 5.8 6.3.8-4.6 4.4 1.2 6.3L12 17.2 6.4 20.3l1.2-6.3L3 9.6l6.3-.8z"/></svg>`;

export default async function handler(req, res) {
  securityHeaders(res, { noStore: true, html: true });
  if (!hasValidSession(req)) {
    res.setHeader("Location", "/login");
    return res.status(302).end();
  }
  const c = cfg();
  const now = Date.now();

  const r = redis();
  const ids = await r.zrange("msgs", 0, -1, { rev: true });
  const shownIds = ids.slice(0, MAX_ROWS);
  // One batched read instead of a round-trip per row.
  const rows = shownIds.length ? (await r.mget(...shownIds.map((id) => `msg:${id}`))).filter(Boolean) : [];

  // Health: when did each tracker (add-in / Gmail) last register a send? Uses
  // the heartbeat keys written by /register, and also the rows themselves. A
  // silent source is the signature of a broken integration (e.g. the Gmail
  // extension losing its context).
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
  const outlookOn = await isAddinEnabled();
  const isStale = (s) => now - lastSeen[s] > c.STALE_DAYS * 86400000;
  const lastSend = (s) => (lastSeen[s] ? `last send ${span(now - lastSeen[s])} ago` : "no sends yet");
  // A deliberately switched-off Outlook add-in is not "silent", don't warn
  // about it (dashboard.js shows or hides that warning when the switch flips).
  const warnings = SOURCES.filter(isStale)
    .map(
      (s) =>
        `<p class="warning" data-source="${s}"${s === "addin" && !outlookOn ? " hidden" : ""}>` +
        `<strong>Heads up:</strong> no sends from the ${SOURCE_LABEL[s]} in ${esc(c.STALE_DAYS)}+ days. ` +
        `If you have sent mail from it since, tracking there may be broken.</p>`
    )
    .join("");

  const count = { all: rows.length, waiting: 0, opened: 0, important: 0, snoozed: 0 };
  const body = rows
    .map((m) => {
      const st = statusOf(m, c, now);
      const opened = st.kind !== "none";
      const snoozed = !!m.snoozed && !opened;
      const important = !!m.important;
      if (opened) count.opened++;
      else if (snoozed) count.snoozed++;
      else count.waiting++;
      if (important) count.important++;

      const sent = shortDate(m.createdAt, c.TZ, now);
      // For the details panel, newest first (latest 50 hits).
      const details = JSON.stringify({
        from: m.account || "",
        via: SOURCE_LABEL[sourceOf(m.id)],
        hint: HINT[st.kind] || "",
        opens: (m.opens || []).slice(-50).reverse().map((o) => ({
          t: shortDate(o.t, c.TZ, now),
          counted: !o.bot,
          what: !o.bot
            ? OPENED_IN[o.k] || "Opened"
            : o.k === "scanner"
            ? "Mail filter scan, not counted"
            : o.k
            ? "Loaded right after sending, not counted"
            : "Automatic load, not counted",
          ua: o.ua || "",
        })),
      });
      return (
        `<tr data-id="${esc(m.id)}" data-sent="${Number(m.createdAt) || 0}" data-rank="${st.rank}" data-opened="${opened ? 1 : 0}" ` +
        `data-snoozed="${snoozed ? 1 : 0}" data-important="${important ? 1 : 0}" ` +
        `data-chip="${esc(st.chip)}" data-note="${esc(st.note)}" data-details="${esc(details)}">` +
        `<td class="c-sel"><input type="checkbox" class="sel" aria-label="Select ${esc(m.subject)}"></td>` +
        `<td class="c-mail"><button class="open" aria-expanded="false"><bdi class="subject">${esc(m.subject) || "(no subject)"}</bdi>` +
        `<span class="to">To <bdi>${esc(m.to)}</bdi></span></button></td>` +
        `<td class="c-sent">${esc(sent)}</td>` +
        `<td class="c-status"><span class="chip is-${snoozed ? "snoozed" : st.kind}">${esc(snoozed ? "Snoozed" : st.chip)}</span>` +
        `<span class="note">${esc(snoozed ? "No reminders" : st.note)}</span></td>` +
        `<td class="c-act"><button class="star" aria-pressed="${important}" aria-label="Important: ${esc(m.subject)}" ` +
        `title="Important: extra reminders at 3 and 7 days if still not opened">${STAR}</button>` +
        // Snoozing only stops "not opened" reminders, so an opened email has none to stop.
        (opened ? "" : `<button class="snooze" title="Stop or resume the not opened reminders">${snoozed ? "Unsnooze" : "Snooze"}</button>`) +
        `</td></tr>`
      );
    })
    .join("");

  const tabs = [["all", "All"], ["waiting", "Waiting"], ["opened", "Opened"], ["important", "Important"], ["snoozed", "Snoozed"]]
    .map(([f, label]) => `<button class="tab" data-filter="${f}" aria-pressed="${f === "all"}">${label} <span>${count[f]}</span></button>`)
    .join("");

  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.status(200).send(
    `${HEAD}<title>MailTracking</title><style>${BASE_CSS}${CSS}</style></head><body>` +
      `<header><div class="bar"><div class="brand">${LOGO}<span>MailTracking</span></div>` +
      `<div class="sources">` +
      `<button id="outlook" role="switch" aria-checked="${outlookOn}" ` +
      `title="While Outlook tracking is off, new Outlook sends are not tracked and alert emails for earlier ones are silenced. Opens are still recorded.">` +
      `<span class="track"><span></span></span><span><strong>Outlook <span id="outlookword">${outlookOn ? "on" : "off"}</span></strong>, ${lastSend("addin")}</span></button>` +
      `<span class="source"><span class="dot${isStale("gmail") ? " stale" : ""}"></span><span><strong>Gmail</strong>, ${lastSend("gmail")}</span></span>` +
      `</div>` +
      `<button id="menu" aria-label="Menu" aria-expanded="false" aria-controls="nav"><svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>` +
      `<nav id="nav"><button id="theme">Dark</button><a href="/api/export">Export CSV</a><a href="/logout">Log out</a></nav>` +
      `</div></header>` +
      `<main>${warnings}` +
      `<div class="top"><h1>Tracked emails</h1>` +
      `<input type="search" id="q" aria-label="Search tracked emails" placeholder="Search emails, accounts or status"></div>` +
      `<div class="tabs">${tabs}</div>` +
      `<div id="bulk" hidden><strong id="bulktext" role="status"></strong><button id="bulkcancel">Cancel</button><button id="bulkdel">Delete</button></div>` +
      `<div class="cols"><div class="list"><table id="tbl"><thead><tr>` +
      `<th scope="col" class="c-sel"><input type="checkbox" id="selall" aria-label="Select all shown"></th>` +
      `<th scope="col" class="c-mail"><button data-sort="subject">Email</button></th>` +
      `<th scope="col" class="c-sent" aria-sort="descending"><button data-sort="sent">Sent</button></th>` +
      `<th scope="col" class="c-status"><button data-sort="rank">Status</button></th>` +
      `<th scope="col" class="c-act">Actions</th>` +
      `</tr></thead><tbody>${body}</tbody></table>` +
      `<p id="empty"${rows.length ? " hidden" : ""}>${rows.length ? "" : "No tracked emails yet. They show up here after you send one."}</p></div>` +
      `<aside id="panel" aria-label="Email details" hidden></aside></div>` +
      (ids.length > MAX_ROWS ? `<p class="more">Showing the newest ${MAX_ROWS} of ${ids.length}. Export CSV has all of them.</p>` : "") +
      `</main><div id="toast" role="status"></div>` +
      `<script src="/dashboard.js" defer></script></body></html>`
  );
}

const CSS = `
  header{background:var(--card);border-bottom:1px solid var(--line)}
  .bar,main{max-width:1240px;margin:0 auto;padding:12px 24px}
  .bar{display:flex;flex-wrap:wrap;gap:4px 24px;align-items:center;position:relative}
  .sources{display:flex;flex-wrap:wrap;gap:0 20px;align-items:center;flex:1;color:var(--mute);font-size:13px}
  .sources strong{color:var(--ink);font-weight:600}
  .source,#outlook{display:flex;gap:8px;align-items:center;text-align:left}
  .track{flex:none;width:34px;height:20px;border-radius:10px;padding:2px;background:var(--mute)}
  .track span{display:block;width:16px;height:16px;border-radius:8px;background:var(--card)}
  #outlook[aria-checked=true] .track{background:var(--ok)}
  #outlook[aria-checked=true] .track span{margin-left:14px}
  .dot{flex:none;width:8px;height:8px;border-radius:4px;background:var(--ok)}
  .dot.stale{background:var(--star)}
  #menu{display:none;width:44px;margin-right:-10px}
  nav{display:flex;gap:18px;align-items:center;font-size:13px}
  nav a,nav button{color:var(--mute);text-decoration:underline}
  nav a:hover,nav button:hover{color:var(--ink)}
  main{padding-top:24px;padding-bottom:88px;display:flex;flex-direction:column;gap:16px}
  .warning{background:var(--warnbg);color:var(--warn);border-radius:8px;padding:10px 14px}
  .top{display:flex;flex-wrap:wrap;gap:12px 24px;align-items:center;justify-content:space-between}
  h1{font-size:22px;font-weight:650}
  #q{flex:0 1 360px;min-width:0;height:44px;padding:0 14px;background:var(--card);border:1px solid var(--field);border-radius:8px}
  #q::placeholder{color:var(--mute);opacity:1}
  .tabs{display:flex;gap:8px;flex-wrap:wrap}
  .tab{flex:none;padding:0 14px;border-radius:8px;border:1px solid var(--line);background:var(--card);font-weight:600}
  .tab span{font-weight:400}
  .tab[aria-pressed=true]{border-color:var(--acc);background:var(--accbg);color:var(--acc)}
  #bulk{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:center;background:var(--accbg);border-radius:8px;padding:6px 14px}
  #bulktext{flex:1 1 200px;font-weight:600}
  #bulkcancel{padding:0 12px}
  #bulkdel{padding:0 14px;border-radius:8px;border:1px solid var(--bad);background:var(--card);color:var(--bad);font-weight:600}
  .cols{display:flex;gap:16px;align-items:flex-start}
  .list{flex:1;min-width:0;background:var(--card);border:1px solid var(--line);border-radius:10px;overflow:clip}
  table{width:100%;border-collapse:separate;border-spacing:0;table-layout:fixed}
  th,td{padding:10px 12px;text-align:left;vertical-align:middle;border-bottom:1px solid var(--line)}
  th{padding-top:2px;padding-bottom:2px;color:var(--mute);font-size:13px;font-weight:600}
  th button{font-weight:600}
  th[aria-sort=ascending] button::after{content:" \\2191"}
  th[aria-sort=descending] button::after{content:" \\2193"}
  tbody tr:last-child td{border-bottom:0}
  tbody tr{cursor:pointer}
  tbody tr:hover td,tbody tr.current td{background:var(--soft)}
  th.c-sel{width:44px}th.c-sent{width:140px}th.c-status{width:220px}th.c-act{width:150px}
  .c-sel input{display:block;width:18px;height:18px;margin:0;accent-color:var(--acc)}
  .open{display:block;width:100%;text-align:left;overflow-wrap:anywhere}
  .subject{display:block;font-weight:600;text-align:left}
  .to{display:block;color:var(--mute);font-size:13px}
  .c-sent{color:var(--mute);font-size:13px}
  .chip{display:inline-block;padding:2px 8px;border-radius:6px;font-size:13px;font-weight:600;background:var(--soft)}
  .chip.is-open{background:var(--okbg);color:var(--ok)}
  .chip.is-none{background:var(--warnbg);color:var(--warn)}
  .chip.is-snoozed{color:var(--mute)}
  tr:hover .chip.is-maybe,tr.current .chip.is-maybe,tr:hover .chip.is-snoozed,tr.current .chip.is-snoozed{background:var(--card)}
  .note{display:block;margin-top:2px;color:var(--mute);font-size:13px}
  td.c-act{white-space:nowrap;padding:0 8px}
  .star{width:44px;height:44px;vertical-align:middle}
  .star svg{display:block;margin:auto;fill:none;stroke:var(--mute)}
  .star[aria-pressed=true] svg{fill:var(--star);stroke:var(--star)}
  .snooze{padding:0 4px;color:var(--mute);font-size:13px;text-decoration:underline;vertical-align:middle}
  .snooze:hover{color:var(--ink)}
  #empty{padding:32px 16px;color:var(--mute)}
  .more{color:var(--mute)}
  #panel{flex:0 0 300px;min-width:0;position:sticky;top:16px;max-height:calc(100vh - 32px);overflow-y:auto;background:var(--card);
    border:1px solid var(--line);border-radius:10px;padding:18px;display:flex;flex-direction:column;gap:14px;overflow-wrap:anywhere}
  #panel .head{display:flex;gap:8px;justify-content:space-between;align-items:flex-start}
  #panel h2{font-size:16px;font-weight:650;padding-top:4px}
  #panel h3{font-size:13px;font-weight:600;color:var(--mute)}
  #panel .close{flex:none;width:44px;margin:-8px -10px 0 0;color:var(--mute);font-size:24px;line-height:1}
  .meta,.hit small,#panel details{color:var(--mute);font-size:13px}
  .hint{background:var(--soft);border-radius:8px;padding:10px 12px;font-size:13px}
  .hits{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
  .hit{position:relative;padding-left:20px}
  .hit::before{content:"";position:absolute;left:0;top:5px;width:10px;height:10px;border-radius:5px;border:2px solid var(--mute)}
  .hit.counted::before{background:var(--ok);border-color:var(--ok)}
  .hit strong{display:block;font-weight:600}
  .hit small{display:block}
  #panel summary{cursor:pointer;padding:8px 0}
  #panel code{display:block;font-size:12px;margin-bottom:8px}
  #toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:3;width:max-content;max-width:calc(100vw - 32px)}
  #toast div{display:flex;gap:16px;align-items:center;background:var(--ink);color:var(--card);border-radius:8px;padding:4px 16px}
  #toast span{padding:10px 0}
  #toast button{flex:none;font-weight:650;text-decoration:underline}
  @media (max-width:1000px){
    #panel{position:fixed;z-index:2;top:auto;right:0;bottom:0;left:0;max-height:70vh;border-radius:14px 14px 0 0;box-shadow:0 -8px 30px rgb(0 0 0/.25)}
  }
  @media (max-width:860px){
    .bar{padding:8px 16px}
    .brand{flex:1}
    .sources{order:3;flex-basis:100%}
    #menu{display:block}
    nav{display:none;position:absolute;right:12px;top:54px;z-index:2;flex-direction:column;align-items:stretch;gap:0;min-width:160px;
      background:var(--card);border:1px solid var(--line);border-radius:10px;box-shadow:0 8px 24px rgb(0 0 0/.18);font-size:14px}
    nav.shown{display:flex}
    nav a,nav button{padding:11px 16px;text-align:left;text-decoration:none;color:var(--ink)}
    main{padding:14px 16px 88px;gap:12px}
    #q{flex:1 1 100%;font-size:16px}
    .tabs{flex-wrap:nowrap;overflow-x:auto;margin:0 -16px;padding:3px 16px}
    .tab{padding:0 12px}
    .list{background:none;border:0;overflow:visible}
    table,thead,tbody{display:block}
    thead tr{display:flex;gap:18px;align-items:center;padding:0 14px}
    thead th{border:0;padding:0;width:auto!important}
    thead .c-act{display:none}
    tbody{display:flex;flex-direction:column;gap:12px}
    tbody tr{display:grid;grid-template-columns:32px minmax(0,1fr) auto;align-items:center;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 14px}
    tbody tr.current{border-color:var(--acc)}
    tbody td,tbody tr:hover td,tbody tr.current td{border:0;padding:0;background:none}
    tr:hover .chip.is-maybe,tr.current .chip.is-maybe,tr:hover .chip.is-snoozed,tr.current .chip.is-snoozed{background:var(--soft)}
    td.c-sel{grid-area:1/1}
    td.c-mail{grid-area:1/2}
    td.c-act{grid-area:1/3/3/4;display:flex;flex-direction:column;align-items:center;padding:0;margin-right:-8px}
    td.c-status{grid-area:2/2;display:flex;flex-wrap:wrap;gap:2px 10px;align-items:center;margin-top:6px}
    td.c-status .note{margin:0}
    td.c-sent{grid-area:3/2;margin-top:4px}
    td.c-sent::before{content:"Sent "}
    #empty{padding:24px 0}
  }
`;
