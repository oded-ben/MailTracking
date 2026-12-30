const baseEl = document.getElementById("base");
const keyEl = document.getElementById("key");
const statusEl = document.getElementById("status");
const showEl = document.getElementById("show");
const dashboardEl = document.getElementById("dashboard");
const failureEl = document.getElementById("failure");
const failureTextEl = document.getElementById("failure-text");

function linkDashboard(base) {
  dashboardEl.hidden = !/^https?:\/\//i.test(base || "");
  if (!dashboardEl.hidden) dashboardEl.href = `${base}/dashboard`;
}

showEl.addEventListener("click", () => {
  const hidden = keyEl.type === "password";
  keyEl.type = hidden ? "text" : "password";
  showEl.textContent = hidden ? "Hide" : "Show";
  showEl.setAttribute("aria-label", hidden ? "Hide key" : "Show key");
});

function showFailure(f) {
  failureEl.hidden = !f;
  if (!f) return;
  const many = f.count === 1 ? "1 email was" : `${f.count} emails were`;
  failureTextEl.textContent =
    `${many} sent without tracking. Last: "${f.subject}", ${new Date(f.at).toLocaleString()}. ${f.error}`;
}
chrome.storage.local.get(["mtFailure"], (res) => showFailure(res.mtFailure));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.mtFailure) showFailure(changes.mtFailure.newValue);
});

function setStatus(text, kind) {
  statusEl.textContent = text;
  statusEl.className = `box ${kind || ""}`;
}

function readForm() {
  return { base: baseEl.value.trim().replace(/\/+$/, ""), key: keyEl.value.trim() };
}

// `prefix` says whether the settings were also saved.
// Only the newest run may write the status line.
let run = 0;
async function test({ base, key }, prefix) {
  const mine = ++run;
  setStatus(`${prefix}Testing the connection...`);
  const result = await mtTestConnection(base, key);
  if (mine !== run) return;
  if (result.ok) setStatus(`${prefix}Connected. The key works.`, "ok");
  else setStatus(`${prefix}${result.error}`, "bad");
}

document.getElementById("save").addEventListener("click", () => {
  const config = readForm();
  chrome.storage.sync.set({ mtConfig: config }, () => {
    if (chrome.runtime.lastError) {
      setStatus(`Not saved: ${chrome.runtime.lastError.message}`, "bad");
      return;
    }
    linkDashboard(config.base);
    test(config, "Saved. ");
  });
});

document.getElementById("dismiss").addEventListener("click", () => {
  chrome.storage.local.remove("mtFailure");
});

chrome.storage.sync.get(["mtConfig"], (res) => {
  const c = res.mtConfig || {};
  baseEl.value = c.base || "";
  keyEl.value = c.key || "";
  linkDashboard(c.base);
  // Say right away whether tracking works, without a click.
  if (c.base && c.key) test({ base: c.base, key: c.key }, "");
  else setStatus("Not set up yet. Fill in both fields, then press Save and test.");
});
