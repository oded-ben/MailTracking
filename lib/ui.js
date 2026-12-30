// Look and text helpers shared by the two HTML pages (dashboard, login).

// Escapes all five HTML-significant characters, not just &<> - these values
// go into element content AND attribute values, and id/subject/to/account all
// originate from /register, which anyone holding ADDIN_KEY can call. Without
// quote escaping, a crafted id like `x" onmouseover="..." could break out of
// the attribute and inject arbitrary HTML attributes into the page.
export const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (x) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[x])
  );

const DARK =
  "color-scheme:dark;--bg:#10151d;--card:#181f2a;--ink:#e8ecf3;--mute:#a3aebf;--line:#2b3442;--field:#66758b;--soft:#222b38;" +
  "--acc:#9dbbff;--onacc:#10151d;--accbg:#233559;--ok:#86dfc0;--okbg:#143a30;--warn:#ffcf87;--warnbg:#432f10;--star:#ffc35c;--bad:#ff9d92";

// Follows the system's light/dark setting unless the dashboard's Dark/Light
// button stored a choice (public/theme.js puts it on <html data-theme>).
export const BASE_CSS = `
  :root{color-scheme:light;--bg:#f3f5f8;--card:#fff;--ink:#17202e;--mute:#566173;--line:#dde2ea;--field:#7f8a9b;--soft:#eef1f6;
    --acc:#1d4ed8;--onacc:#fff;--accbg:#e4ecff;--ok:#0b5f48;--okbg:#d9f2e8;--warn:#7d4700;--warnbg:#ffedcf;--star:#a86400;--bad:#b42318}
  :root[data-theme=dark]{${DARK}}
  @media (prefers-color-scheme:dark){:root:not([data-theme=light]){${DARK}}}
  *,*::before{box-sizing:border-box}
  [hidden]{display:none!important}
  body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
  h1,h2,h3,p{margin:0}
  button,input{font:inherit;color:inherit}
  button{cursor:pointer;background:none;border:0;padding:0;min-height:44px}
  button:disabled{opacity:.6;cursor:default}
  :focus-visible{outline:2px solid var(--acc);outline-offset:2px}
  .brand{display:flex;gap:10px;align-items:center;font-size:16px;font-weight:650}
  .brand svg{flex:none;stroke:var(--acc)}
`;

export const HEAD =
  `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<link rel="icon" href="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMDAgMTAwIj48dGV4dCB5PSIwLjllbSIgZm9udC1zaXplPSI5MCI+8J+TpzwvdGV4dD48L3N2Zz4=">` +
  `<script src="/theme.js"></script>`;

export const LOGO =
  `<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">` +
  `<path d="M3 6h18v13H3z"/><path d="M3 7l9 7 9-7"/></svg>`;

// "30 Dec, 10:05", with the year once it isn't the current one.
export function shortDate(ts, tz, now = Date.now()) {
  if (!ts) return "-";
  const year = (t) => new Date(t).toLocaleDateString("en-GB", { year: "numeric", timeZone: tz });
  const opts = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz };
  try {
    if (year(ts) !== year(now)) opts.year = "numeric";
    return new Date(ts).toLocaleString("en-GB", opts);
  } catch {
    return new Date(ts).toISOString().slice(0, 16).replace("T", " "); // bad TRACKER_TZ
  }
}

// "12 min" / "5 h" / "3 days"
export function span(ms) {
  const mins = Math.max(1, Math.round(ms / 60000));
  if (mins < 60) return `${mins} min`;
  if (mins < 60 * 48) return `${Math.round(mins / 60)} h`;
  return `${Math.round(mins / 1440)} days`;
}
