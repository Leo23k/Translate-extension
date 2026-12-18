const $ = (id) => document.getElementById(id);
const status = (m) => { $("status").textContent = m; clearTimeout(status.t); status.t = setTimeout(() => { $("status").textContent = ""; }, 1500); };

chrome.storage.sync.get({ keepTerms: [], keepDefaults: true }, (s) => {
  $("keepDefaults").checked = s.keepDefaults !== false;
  $("keepTerms").value = (Array.isArray(s.keepTerms) ? s.keepTerms : []).join("\n");
});

chrome.runtime.sendMessage({ type: "keepDefaults" }, (r) => {
  void chrome.runtime.lastError;
  const list = r && r.ok ? [...new Set(r.list)] : [];
  $("cnt").textContent = list.length;
  const box = $("defaults");
  for (const t of list) { const sp = document.createElement("span"); sp.textContent = t; box.appendChild(sp); }
});

$("keepDefaults").addEventListener("change", () => {
  chrome.storage.sync.set({ keepDefaults: $("keepDefaults").checked }, () => status("Đã lưu"));
});

$("keepTerms").addEventListener("change", () => {
  const terms = [...new Set($("keepTerms").value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean))];
  chrome.storage.sync.set({ keepTerms: terms }, () => status("Đã lưu"));
});
