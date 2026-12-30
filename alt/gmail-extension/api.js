// Shared by the service worker (background.js) and the popup (popup.js).
// POSTs to /register and turns every outcome into { ok, error }, where error
// is a sentence to show the user. Never throws.
async function mtPost(base, key, body) {
  if (!base || !key) {
    return { ok: false, error: "Not set up yet: enter the dashboard address and Gmail key, then press Save and test." };
  }
  let res;
  try {
    res = await fetch(`${base}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Track-Key": key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    // Wrong URL, offline, timeout, or a domain missing from host_permissions.
    return { ok: false, error: "Couldn't reach the server. Check the dashboard address and your connection." };
  }
  // fetch() only rejects on network errors, so a refused key (403) has to be
  // checked here. Also require our own JSON, so some other site answering 200
  // doesn't pass for the tracker.
  const data = await res.json().catch(() => null);
  if (res.ok && data && data.ok === true) return { ok: true };
  if (res.status === 403) {
    return { ok: false, error: "The server refused the key. It must match GMAIL_KEY for Production in Vercel (redeploy after changing it)." };
  }
  if (res.status === 429) {
    return { ok: false, error: "Too many requests in the last hour. Try again later." };
  }
  return { ok: false, error: `Unexpected answer from the server (HTTP ${res.status}). Check the dashboard address.` };
}

// Checks the URL and key without creating a tracked email.
function mtTestConnection(base, key) {
  return mtPost(base, key, { id: "gmail-connection-test", test: true });
}
