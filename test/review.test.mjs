import { test, mock } from "node:test";
import assert from "node:assert/strict";

const store = new Map(); const ttl = new Map();
const delay = () => new Promise((r) => setTimeout(r, Math.random() * 15));
const clone = (v) => (v === undefined || v === null ? null : JSON.parse(JSON.stringify(v)));
class FakeRedis {
  async get(k) { await delay(); return clone(store.get(k)); }
  async set(k, v, o = {}) { await delay(); if (o.nx && store.has(k)) return null; store.set(k, clone(v)); return "OK"; }
  async mget(...ks) { return ks.map((k) => clone(store.get(k))); }
  async del(...ks) { let n = 0; for (const k of ks) if (store.delete(k)) n++; return n; }
  async incr(k) { const n = Number(store.get(k) || 0) + 1; store.set(k, n); return n; }
  async expire() { return 1; }
  async eval(_s, [k], [tok]) { if (store.get(k) === tok) { store.delete(k); return 1; } return 0; }
  async zadd(k, { score, member }) { const z = store.get(k) || []; z.push([score, member]); store.set(k, z); }
  async zrange(k, a, b, o = {}) { let z = [...(store.get(k) || [])].sort((x, y) => x[0] - y[0]); if (o.byScore) z = z.filter(([s]) => s >= a && s <= b); if (o.rev) z.reverse(); return z.map((x) => x[1]); }
  async zrem(k, ...ms) { store.set(k, (store.get(k) || []).filter(([, m]) => !ms.includes(m))); }
  async zremrangebyscore(k, a, b) { store.set(k, (store.get(k) || []).filter(([s]) => s < a || s > b)); }
  async rpush(k, v) { const l = store.get(k) || []; l.push(clone(v)); store.set(k, l); }
  async lrange(k) { return clone(store.get(k) || []); }
  async ltrim(k, a) { store.set(k, (store.get(k) || []).slice(a)); }
}
mock.module("@upstash/redis", { namedExports: { Redis: FakeRedis } });

Object.assign(process.env, { SHARED_SECRET: "shared", ADDIN_KEY: "addinkey", KV_REST_API_URL: "x", KV_REST_API_TOKEN: "y",
  RESEND_API_KEY: "re", NOTIFY_TO: "me@example.com", IGNORE_FIRST_SECONDS: "0", UNOPENED_HOURS: "24" });

let mailOk = true; const mails = [];
globalThis.fetch = async (_u, o) => { mails.push(JSON.parse(o.body).subject); return { ok: mailOk, status: mailOk ? 200 : 500, text: async () => "boom" }; };

const register = (await import("../api/register.js")).default;
const login = (await import("../api/login.js")).default;
const pixel = (await import("../api/pixel.js")).default;
const T = await import("../lib/tracker.js");

function call(h, { method = "GET", headers = {}, body, query = {} } = {}) {
  return new Promise((resolve) => {
    const res = { code: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; },
      json(b) { resolve({ code: this.code, body: b }); }, send(b) { resolve({ code: this.code, body: b }); }, end() { resolve({ code: this.code }); } };
    h({ method, headers: { host: "t.test", "x-forwarded-for": headers.ip || "1.1.1.1", ...headers }, body, query }, res);
  });
}
const reg = (id, key = "addinkey", extra = {}) => call(register, { method: "POST", headers: { "x-track-key": key, ip: extra.ip }, body: { id, subject: extra.subject || "Hello", to: extra.to || `a${Math.random()}@b.c` } });

test("fix 1: register never overwrites an existing id", async () => {
  assert.equal((await reg("addin-abc-1", "addinkey", { subject: "Original" })).code, 200);
  const again = await reg("addin-abc-1", "addinkey", { subject: "Hacked" });
  assert.equal(again.code, 409);
  assert.equal(store.get("msg:addin-abc-1").subject, "Original");
});
test("fix 1: ADDIN_KEY can't register gmail ids; bad ids rejected", async () => {
  assert.equal((await reg("gmail-x-1")).code, 403);
  assert.equal((await reg("gmail-x-1", "shared")).code, 200);
  assert.equal((await reg('addin-"><script>')).code, 400);
});
test("fix 2: register and login are rate limited per IP", async () => {
  process.env.REGISTER_LIMIT_PER_HOUR = "200";
  let last;
  for (let i = 0; i < 201; i++) last = await reg(`addin-rl-${i}`, "addinkey", { ip: "9.9.9.9" });
  assert.equal(last.code, 429);
  assert.equal((await reg("addin-other-ip", "addinkey", { ip: "8.8.8.8" })).code, 200);
  const codes = [];
  for (let i = 0; i < 11; i++) codes.push((await call(login, { method: "POST", headers: { ip: "7.7.7.7" }, body: { password: "nope" } })).code);
  assert.deepEqual(codes.slice(0, 10), Array(10).fill(401));
  assert.equal(codes[10], 429);
});
test("fix 4: concurrent pixel hits keep every open and alert once", async () => {
  await reg("addin-race-1", "addinkey", { ip: "5.5.5.5" });
  mails.length = 0;
  const ua = { "user-agent": "Mozilla/5.0 Chrome/120" };
  await Promise.all(Array.from({ length: 6 }, () => call(pixel, { headers: ua, query: { id: "addin-race-1.gif" } })));
  const m = store.get("msg:addin-race-1");
  assert.equal(m.opens.length, 6);
  assert.equal(mails.filter((s) => s.includes("Opened: ")).length, 1);
});
test("fix 4: snooze racing a pixel hit doesn't erase the open", async () => {
  await reg("addin-race-2", "addinkey", { ip: "5.5.5.6" });
  await Promise.all([call(pixel, { headers: { "user-agent": "Chrome" }, query: { id: "addin-race-2" } }), T.setSnoozed("addin-race-2", true)]);
  const m = store.get("msg:addin-race-2");
  assert.equal(m.opens.length, 1); assert.equal(m.snoozed, true);
});
test("fix 5: failed first-open alert is retried on the next open", async () => {
  await reg("addin-fail-1", "addinkey", { ip: "5.5.5.7" });
  mailOk = false;
  await call(pixel, { headers: { "user-agent": "Chrome" }, query: { id: "addin-fail-1" } });
  assert.equal(store.get("msg:addin-fail-1").notifiedFirst, false);
  mailOk = true; mails.length = 0;
  await call(pixel, { headers: { "user-agent": "Chrome" }, query: { id: "addin-fail-1" } });
  assert.equal(store.get("msg:addin-fail-1").notifiedFirst, true);
  assert.equal(mails.filter((s) => s.includes("Opened: ")).length, 1);
});
test("fix 5: sweep only marks 'not opened' as sent when the email went out", async () => {
  const old = Date.now() - 30 * 3600000;
  store.set("msg:addin-old-1", { id: "addin-old-1", subject: "Old", to: "x@y.z", createdAt: old, opens: [] });
  await T.redis().zadd("msgs", { score: old, member: "addin-old-1" });
  mailOk = false;
  let r = await T.runSweep();
  assert.ok(r.failed >= 1);
  assert.notEqual(store.get("msg:addin-old-1").notifiedUnopened, true);
  mailOk = true;
  r = await T.runSweep();
  assert.equal(store.get("msg:addin-old-1").notifiedUnopened, true);
});
test("fix 5: digest keeps queued events when sending fails", async () => {
  process.env.DIGEST_MODE = "1";
  await T.queueDigestEvent("Opened: A", "text A");
  mailOk = false;
  await T.runSweep();
  assert.equal(store.get("digest:queue").length, 1);
  mailOk = true;
  await T.runSweep();
  assert.equal(store.get("digest:queue").length, 0);
  delete process.env.DIGEST_MODE;
});

test("secrets: new per-job secrets replace SHARED_SECRET once set", async () => {
  const snooze = (await import("../api/snooze.js")).default;
  // Not set yet: SHARED_SECRET still works everywhere (no behaviour change on deploy).
  assert.equal((await call(login, { method: "POST", headers: { ip: "6.6.6.1" }, body: { password: "shared" } })).code, 200);
  Object.assign(process.env, { DASHBOARD_PASSWORD: "pw", ADMIN_KEY: "admin", GMAIL_KEY: "gk", SESSION_SECRET: "sess" });
  try {
    assert.equal((await call(login, { method: "POST", headers: { ip: "6.6.6.2" }, body: { password: "shared" } })).code, 401);
    const ok = await call(login, { method: "POST", headers: { ip: "6.6.6.3" }, body: { password: "pw" } });
    assert.equal(ok.code, 200);
    // Admin endpoints: old key refused, ADMIN_KEY accepted.
    await reg("gmail-sec-1", "gk", { ip: "6.6.6.4" });
    assert.equal((await call(snooze, { method: "POST", headers: { "x-track-key": "shared" }, body: { id: "gmail-sec-1", snoozed: true } })).code, 403);
    assert.equal((await call(snooze, { method: "POST", headers: { "x-track-key": "admin" }, body: { id: "gmail-sec-1", snoozed: true } })).code, 200);
    // GMAIL_KEY registers only gmail- ids; SHARED_SECRET no longer registers.
    assert.equal((await reg("addin-sec-2", "gk", { ip: "6.6.6.5" })).code, 403);
    assert.equal((await reg("gmail-sec-3", "shared", { ip: "6.6.6.6" })).code, 403);
    // Session cookies signed with the old secret stop working.
    process.env.SESSION_SECRET = "";
    const oldToken = T.createSessionToken();
    process.env.SESSION_SECRET = "sess";
    assert.equal(T.verifySessionToken(oldToken), false);
    assert.equal(T.verifySessionToken(T.createSessionToken()), true);
  } finally {
    for (const k of ["DASHBOARD_PASSWORD", "ADMIN_KEY", "GMAIL_KEY", "SESSION_SECRET"]) delete process.env[k];
  }
});

test("connection test: checks the key and stores nothing", async () => {
  const ping = (key) => call(register, { method: "POST", headers: { "x-track-key": key, ip: "4.4.4.4" }, body: { id: "gmail-connection-test", test: true } });
  process.env.GMAIL_KEY = "gk";
  store.delete("lastseen:gmail");
  try {
    assert.deepEqual(await ping("gk"), { code: 200, body: { ok: true, test: true } });
    assert.equal((await ping("wrong")).code, 403);
    assert.equal((await ping("addinkey")).code, 403); // the public add-in key isn't a Gmail key
    assert.equal(store.has("msg:gmail-connection-test"), false);
    assert.equal(store.has("lastseen:gmail"), false); // must not look like a real send
  } finally {
    delete process.env.GMAIL_KEY;
  }
});
