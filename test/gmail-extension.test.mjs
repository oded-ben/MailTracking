// The Gmail extension's service worker, run in a VM with a fake chrome API.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const read = (f) => fs.readFileSync(new URL(`../alt/gmail-extension/${f}`, import.meta.url), "utf8");
const json = (status, body) => ({ ok: status < 300, status, json: async () => body });

function load(respond, stored = {}) {
  const local = { ...stored };
  const badge = { text: "" };
  let onMessage, onChanged;
  const chrome = {
    runtime: { onMessage: { addListener: (f) => (onMessage = f) } },
    action: {
      setBadgeText: ({ text }) => (badge.text = text),
      setBadgeBackgroundColor: () => {},
      setTitle: ({ title }) => (badge.title = title),
    },
    storage: {
      onChanged: { addListener: (f) => (onChanged = f) },
      local: {
        get: (_k, cb) => (cb ? cb({ ...local }) : Promise.resolve({ ...local })),
        set: async (o) => { Object.assign(local, o); onChanged({ mtFailure: { newValue: local.mtFailure } }, "local"); },
        remove: async (k) => { delete local[k]; onChanged({ mtFailure: {} }, "local"); },
      },
    },
  };
  const requests = [];
  const fetch = async (url, o) => { requests.push({ url, key: o.headers["X-Track-Key"], body: JSON.parse(o.body) }); return respond(); };
  const ctx = vm.createContext({ chrome, fetch, AbortSignal, Date, importScripts: (f) => vm.runInContext(read(f), ctx) });
  vm.runInContext(read("background.js"), ctx);
  const send = (over = {}) => new Promise((resolve) =>
    onMessage({ type: "mt-register", base: "https://t.test", key: "k", id: "gmail-1", subject: "Hi", to: "a@b.c", account: "me", ...over }, {}, resolve));
  return { send, local, badge, requests, chrome };
}

test("extension: an accepted send leaves no badge", async () => {
  const x = load(() => json(200, { ok: true }));
  assert.equal((await x.send()).ok, true);
  assert.equal(x.badge.text, "");
  assert.deepEqual(x.requests[0], { url: "https://t.test/register", key: "k", body: { id: "gmail-1", subject: "Hi", to: "a@b.c", account: "me" } });
});

test("extension: a refused key, an outage, a wrong site and missing setup all show the badge", async () => {
  const cases = [
    [() => json(403, { error: "forbidden" }), {}, /refused the key/],
    [() => { throw new TypeError("Failed to fetch"); }, {}, /Couldn't reach/],
    [() => json(200, null), {}, /Unexpected answer/],
    [() => json(200, { ok: true }), { base: undefined, key: undefined }, /Not set up/],
  ];
  for (const [respond, over, error] of cases) {
    const x = load(respond);
    assert.equal((await x.send(over)).ok, false);
    assert.equal(x.badge.text, "!");
    assert.match(x.local.mtFailure.error, error);
    assert.equal(x.local.mtFailure.subject, "Hi");
  }
});

test("extension: simultaneous failures are all counted, and only dismissing clears them", async () => {
  let status = 403;
  const x = load(() => json(status, { ok: status === 200 }));
  await Promise.all([x.send(), x.send(), x.send()]);
  assert.equal(x.local.mtFailure.count, 3);
  status = 200;
  await x.send();
  assert.equal(x.badge.text, "!");
  await x.chrome.storage.local.remove("mtFailure");
  assert.equal(x.badge.text, "");
});

test("extension: the badge comes back after a browser restart", () => {
  const x = load(() => json(200, { ok: true }), { mtFailure: { count: 2, error: "e", subject: "s", at: 1 } });
  assert.equal(x.badge.text, "!");
  assert.match(x.badge.title, /2 emails not tracked/);
});
