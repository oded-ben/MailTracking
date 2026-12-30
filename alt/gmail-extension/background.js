// Runs the actual /register call from the service worker, not the content
// script — avoids any interaction with Gmail's own page CSP.
importScripts("api.js");

// A failed registration means that email is not tracked. Sending is never
// blocked, so the red badge is how the user finds out. The failure is kept in
// storage.local as mtFailure { count, error, subject, at }: the popup shows it,
// and the badge survives a browser restart.
function showBadge(failure) {
  chrome.action.setBadgeBackgroundColor({ color: "#c00000" });
  chrome.action.setBadgeText({ text: failure ? "!" : "" });
  chrome.action.setTitle({
    title: failure
      ? `MailTracking: ${failure.count} email${failure.count === 1 ? "" : "s"} not tracked. Click for details.`
      : "MailTracking for Gmail",
  });
}

chrome.storage.local.get(["mtFailure"], (res) => showBadge(res.mtFailure));
// The popup clears mtFailure when the user presses Dismiss.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.mtFailure) showBadge(changes.mtFailure.newValue);
});

// One at a time, so two failures close together are both counted.
let queue = Promise.resolve();
function recordFailure(error, subject) {
  queue = queue
    .then(async () => {
      const { mtFailure } = await chrome.storage.local.get(["mtFailure"]);
      const count = ((mtFailure && mtFailure.count) || 0) + 1;
      await chrome.storage.local.set({ mtFailure: { count, error, subject, at: Date.now() } });
    })
    .catch(() => {});
  return queue;
}

async function registerSend(msg) {
  const result = await mtPost(msg.base, msg.key, {
    id: msg.id,
    subject: msg.subject,
    to: msg.to,
    account: msg.account,
  });
  // A later success doesn't clear the badge: the earlier email is still untracked.
  if (!result.ok) await recordFailure(result.error, msg.subject);
  return result;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== "mt-register") return;
  registerSend(msg).then(sendResponse);
  return true; // keep the message channel open for the async sendResponse
});
