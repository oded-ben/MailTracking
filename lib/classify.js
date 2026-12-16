// Pure classification helpers: which tracker an id came from, and who
// (judging by User-Agent) fetched a pixel.

// 1x1 transparent GIF
export const GIF = Buffer.from(
  "R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==",
  "base64"
);

// Which tracker produced a message, judged from its id: the add-in and the
// Gmail extension prefix theirs; the VBA macro uses a timestamp-style id.
// Sources watched by the dashboard health banner. The retired VBA macro
// ("macro", any other id) is deliberately not listed: it should stay silent.
export const SOURCES = ["addin", "gmail"];
export function sourceOf(id) {
  const s = String(id || "");
  if (s.startsWith("addin-")) return "addin";
  if (s.startsWith("gmail-")) return "gmail";
  return "macro";
}

// Best-effort guess at WHO fetched the pixel, from the User-Agent alone (no IP
// is ever stored). `bot` hits are never counted as opens or alerted on;
// `unreliable` ones count but are flagged in the dashboard and alert text.
//   scanner  - security gateways, crawlers, scripts: not a human
//   gmail    - Google's image proxy: fetches when the mail is actually viewed
//   apple    - Apple Mail / Mail Privacy Protection: may be a prefetch, not a read
//   outlook  - Microsoft clients
//   browser  - ordinary web browser (webmail, or a person loading the URL)
export function classifyUA(ua) {
  const s = String(ua || "").slice(0, 300);
  if (!s.trim()) return { kind: "scanner", label: "no user-agent", bot: true };
  if (/GoogleImageProxy/i.test(s)) return { kind: "gmail", label: "Gmail", bot: false };
  if (
    /mimecast|proofpoint|barracuda|symantec|messagelabs|forcepoint|ironport|trend ?micro|sophos|fireeye|trustwave|zscaler|safelinks|defender|bot\b|crawl|spider|scan|headless|python-requests|python-urllib|curl\/|wget|go-http-client|libwww|java\/|axios|node-fetch|postman/i.test(
      s
    )
  )
    return { kind: "scanner", label: "security scanner / bot", bot: true };
  if (/YahooMailProxy|Yahoo/i.test(s)) return { kind: "browser", label: "Yahoo Mail", bot: false };
  if (/Microsoft Office|Outlook|ms-office/i.test(s)) return { kind: "outlook", label: "Outlook", bot: false };
  // WebKit without a "Safari/" or other browser token = an embedded mail view:
  // Apple Mail, which is also what Mail Privacy Protection prefetches look like.
  if (/AppleWebKit/i.test(s) && !/Safari\/|Chrome|CriOS|FxiOS|Firefox|Edg/i.test(s))
    return { kind: "apple", label: "Apple Mail (maybe prefetch)", bot: false, unreliable: true };
  if (/Chrome|Firefox|Safari|Edg/i.test(s)) return { kind: "browser", label: "browser / webmail", bot: false };
  return { kind: "other", label: "unknown client", bot: false };
}
