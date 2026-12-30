// What the dashboard page says about each email.
import { test, mock } from "node:test";
import assert from "node:assert/strict";

const store = new Map();
class FakeRedis {
  async get(k) { return store.get(k) ?? null; }
  async mget(...ks) { return ks.map((k) => store.get(k) ?? null); }
  async zrange() { return [...store.values()].filter((v) => v.id).sort((a, b) => b.createdAt - a.createdAt).map((m) => m.id); }
}
mock.module("@upstash/redis", { namedExports: { Redis: FakeRedis } });
Object.assign(process.env, { SESSION_SECRET: "sess", KV_REST_API_URL: "x", KV_REST_API_TOKEN: "y", TRACKER_TZ: "UTC" });

const dashboard = (await import("../api/dashboard.js")).default;
const { createSessionToken } = await import("../lib/tracker.js");
const { shortDate, span } = await import("../lib/ui.js");

const HOUR = 3600000;
const hit = (hoursAgo, k, bot = false) => ({ t: Date.now() - hoursAgo * HOUR, k, bot, ua: "UA" });

async function render(emails) {
  store.clear();
  for (const m of emails) store.set(`msg:${m.id}`, { subject: "S", to: "a@example.com", account: "me@example.com", createdAt: Date.now() - 80 * HOUR, opens: [], ...m });
  return page({ cookie: `mt_session=${createSessionToken()}` });
}
function page(headers) {
  return new Promise((resolve) => {
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, send(b) { resolve(b); }, end() { resolve(this); } };
    dashboard({ method: "GET", headers, query: {} }, res);
  });
}
const row = (html, id) => html.match(new RegExp(`<tr data-id="${id}".*?</tr>`, "s"))[0];
const says = (html, id) => row(html, id).match(/class="chip.*?<\/td>/s)[0].replace(/^[^>]*>|<[^>]+>/g, "|");

test("dashboard: signed-out visitors go to the login page", async () => {
  const res = await page({});
  assert.equal(res.code, 302);
  assert.equal(res.headers.Location, "/login");
});

test("dashboard: each status is labelled, with the latest open", async () => {
  const html = await render([
    { id: "gmail-many", opens: [hit(60, "gmail"), hit(5, "gmail")] },
    { id: "gmail-once", opens: [hit(3, "browser")] },
    { id: "gmail-old", opens: [{ t: Date.now() - 3 * HOUR, bot: false }] }, // before the client was recorded
    { id: "gmail-apple", opens: [hit(4, "apple")] },
    { id: "gmail-both", opens: [hit(4, "apple"), hit(2, "gmail")] },
    { id: "gmail-scan", opens: [hit(80, "scanner", true)] },
    { id: "gmail-none" },
    { id: "gmail-snz", snoozed: true },
  ]);
  assert.match(says(html, "gmail-many"), /Opened 2 times.*Last 5 h ago/);
  assert.match(says(html, "gmail-once"), /Opened once.*3 h ago/);
  assert.match(says(html, "gmail-old"), /Opened once/);
  assert.match(says(html, "gmail-apple"), /Maybe opened/);
  assert.match(says(html, "gmail-both"), /Opened 2 times/);
  assert.match(says(html, "gmail-scan"), /Not opened.*Only automatic loads/);
  assert.match(says(html, "gmail-none"), /Not opened.*Waiting 3 days/);
  assert.match(says(html, "gmail-snz"), /Snoozed.*No reminders/);
  const counts = Object.fromEntries([...html.matchAll(/data-filter="(\w+)".*?<span>(\d+)</g)].map((m) => [m[1], +m[2]]));
  assert.deepEqual(counts, { all: 8, waiting: 2, opened: 5, important: 0, snoozed: 1 });
});

test("dashboard: hostile values can't add markup", async () => {
  const bad = `"><img src=x onerror=alert(1)>'`;
  const html = await render([{ id: `addin-${bad}`, subject: bad, to: bad, account: bad, opens: [{ ...hit(1, "gmail"), ua: bad }] }]);
  assert.equal(html.includes("<img"), false);
  assert.equal(html.includes(`"><img`), false);
});

test("dashboard: a silent Outlook add-in is only a warning while it is switched on", async () => {
  assert.match(await render([]), /<p class="warning" data-source="addin">/);
  const realGet = FakeRedis.prototype.get;
  FakeRedis.prototype.get = async (k) => (k === "addin:enabled" ? "off" : null);
  try {
    assert.match(await render([]), /<p class="warning" data-source="addin" hidden>/);
  } finally {
    FakeRedis.prototype.get = realGet;
  }
});

test("dates: year only when it differs, and a bad time zone doesn't break the page", () => {
  const now = Date.UTC(2026, 11, 30);
  assert.equal(shortDate(Date.UTC(2026, 11, 29, 9, 5), "UTC", now), "29 Dec, 09:05");
  assert.match(shortDate(Date.UTC(2025, 11, 29, 9, 5), "UTC", now), /2025/);
  assert.equal(shortDate(Date.UTC(2026, 11, 29, 9, 5), "Nope/Zone", now), "2026-12-29 09:05");
  assert.deepEqual([span(1000), span(90 * 60000), span(72 * HOUR)], ["1 min", "2 h", "3 days"]);
});
