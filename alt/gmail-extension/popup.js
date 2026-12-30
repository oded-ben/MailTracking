const baseEl = document.getElementById("base");
const keyEl = document.getElementById("key");
const statusEl = document.getElementById("status");
const failureEl = document.getElementById("failure");
const failureTextEl = document.getElementById("failure-text");

chrome.storage.sync.get(["mtConfig"], (res) => {
  const c = res.mtConfig || {};
  baseEl.value = c.base || "";
  keyEl.value = c.key || "";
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
  statusEl.className = `status ${kind || ""}`;
}

function readForm() {
  return { base: baseEl.value.trim().replace(/\/+$/, ""), key: keyEl.value.trim() };
}

// Tests what is typed in the form. `prefix` says whether it was also saved.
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
    test(config, "Saved. ");
  });
});

document.getElementById("test").addEventListener("click", () => test(readForm(), ""));

document.getElementById("dismiss").addEventListener("click", () => {
  chrome.storage.local.remove("mtFailure");
});
