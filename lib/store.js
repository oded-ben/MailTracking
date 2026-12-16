// Redis access: the client, rate limiting, per-message locking, and the
// record-level operations the handlers use.
import { Redis } from "@upstash/redis";
import crypto from "node:crypto";
import { TTL } from "./config.js";
import { sourceOf } from "./classify.js";

// Works with either the Vercel "KV" (Upstash) integration or a plain Upstash store.
// Lazy so a deploy without the store wired yet fails loudly only when used,
// not at import time (the pixel endpoint still returns an image).
let _redis;
export function redis() {
  if (!_redis) {
    const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
    if (!url || !token) throw new Error("Upstash Redis env vars are not set");
    _redis = new Redis({ url, token });
  }
  return _redis;
}

// Fixed-window counter: true while `bucket` has made at most `limit` calls in
// the current `windowSec` window. Fails OPEN on any Redis error, so a store
// hiccup never blocks sending mail or signing in.
export async function rateLimit(name, bucket, limit, windowSec) {
  try {
    const r = redis();
    const key = `rl:${name}:${bucket}`;
    // Create the window with its expiry first, then count, so the key can
    // never end up without a TTL (which would lock the bucket out for good).
    await r.set(key, 0, { nx: true, ex: windowSec });
    const n = await r.incr(key);
    if (n === 1) await r.expire(key, windowSec); // key expired between the two calls
    return n <= limit;
  } catch {
    return true;
  }
}

// --- Per-message lock ----------------------------------------------------------
// Every writer of a msg:<id> record (pixel hit, snooze/star, sweep, register's
// dedup fix-up) does read -> modify -> write. Two at the same moment would
// overwrite each other: a lost open, a second "Opened" email, or a snooze
// click erasing an open. A short Redis lock serialises them per message.
const RELEASE_LOCK_LUA =
  'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function withMsgLock(id, fn) {
  const r = redis();
  const key = `lock:msg:${id}`;
  const token = crypto.randomUUID();
  let held = false;
  // Wait up to ~2s. If the lock still can't be had (or Redis errors), run
  // anyway: recording the hit unlocked beats dropping it.
  for (let i = 0; i < 40 && !held; i++) {
    try {
      held = !!(await r.set(key, token, { nx: true, px: 5000 }));
    } catch {
      break;
    }
    if (!held) await sleep(50);
  }
  if (!held) console.warn("[lock] proceeding without lock", { id });
  try {
    return await fn();
  } finally {
    if (held) await r.eval(RELEASE_LOCK_LUA, [key], [token]).catch(() => {});
  }
}

// Locked read-modify-write of one record. `mutate(m)` edits m in place;
// returning false skips the write. Resolves to the record, or null if missing.
export async function updateMsg(id, mutate) {
  return withMsgLock(id, async () => {
    const r = redis();
    const key = `msg:${id}`;
    const m = await r.get(key);
    if (!m) return null;
    if ((await mutate(m)) !== false) await r.set(key, m, { ex: TTL });
    return m;
  });
}

// Mark (or unmark) a message so the "not opened" nudge stops firing for it -
// used by the dashboard's per-row snooze button.
export async function setSnoozed(id, snoozed) {
  return setFlag(id, "snoozed", snoozed);
}

// Set a boolean flag on a message ("snoozed" or "important"). Whitelisted so a
// request body can never write arbitrary fields onto a record.
export async function setFlag(id, name, value) {
  if (name !== "snoozed" && name !== "important") return null;
  return updateMsg(id, (m) => {
    m[name] = !!value;
  });
}

// Every stored message, newest first (batched reads, 500 keys per call).
export async function loadAllRows() {
  const r = redis();
  const ids = await r.zrange("msgs", 0, -1, { rev: true });
  const rows = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    rows.push(...(await r.mget(...chunk.map((id) => `msg:${id}`))).filter(Boolean));
  }
  return rows;
}

// Permanently remove messages (records + index entries). Used by the
// dashboard's bulk Delete; a pixel hit for a deleted id is simply ignored
// afterwards. Returns how many records actually existed.
export async function deleteMessages(ids) {
  if (!ids.length) return 0;
  const r = redis();
  const removed = await r.del(...ids.map((id) => `msg:${id}`));
  await r.zrem("msgs", ...ids);
  return removed;
}

// Master switch for Outlook tracking, flipped from the dashboard. The add-in
// asks /api/addin-switch on every send and, when it is off, adds no pixel and
// registers nothing. Stored as "off" (absent = on); any read failure counts
// as ON so a Redis hiccup never silently stops tracking.
export async function isAddinEnabled() {
  try {
    return (await redis().get("addin:enabled")) !== "off";
  } catch {
    return true;
  }
}

// "Silent mode": while the Outlook switch is OFF, opens on Outlook-originated
// messages are still recorded (the dashboard stays accurate) but no alert or
// reminder emails go out for them. Gmail rows are governed by their own
// switch (chrome://extensions), so they keep alerting.
export async function alertsAllowed(id) {
  return sourceOf(id) === "gmail" || (await isAddinEnabled());
}

export async function setAddinEnabled(on) {
  const r = redis();
  if (on) await r.del("addin:enabled");
  else await r.set("addin:enabled", "off");
}
