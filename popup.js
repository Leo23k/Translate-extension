const $ = (id) => document.getElementById(id);
const sel = $("lang"), btn = $("toggle"), err = $("err");
let tab, host = "", enabled = false;

for (const [code, name] of LANGUAGES) sel.add(new Option(name, code));

function render() {
  btn.textContent = enabled ? "Hiện bản gốc" : "Dịch trang này";
  btn.className = enabled ? "off" : "";
}

async function send(msg) {
  const st = await chrome.runtime.sendMessage({ type: "popupCommand", tabId: tab.id, cmd: msg }).catch(() => null);
  if (!st) err.textContent = "Không chạy được trên trang này (trang hệ thống của Chrome hoặc Web Store).";
  return st;
}

(async () => {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try { host = new URL(tab.url).hostname; } catch {}
  $("host").textContent = host;

  const cfg = await chrome.storage.sync.get({ target: "vi", autoSites: [], autoAll: false });
  sel.value = cfg.target;
  $("autoSite").checked = cfg.autoSites.includes(host);
  $("autoAll").checked = cfg.autoAll;

  const st = await send({ type: "status" });
  if (st) enabled = st.enabled;
  render();
})();

sel.onchange = () => chrome.storage.sync.set({ target: sel.value }); // content script tự dịch lại

btn.onclick = async () => {
  err.textContent = "";
  const r = await send(enabled ? { type: "stop" } : { type: "start", tl: sel.value });
  if (r) { enabled = r.enabled; render(); }
};

$("autoSite").onchange = async (e) => {
  const { autoSites } = await chrome.storage.sync.get({ autoSites: [] });
  const set = new Set(autoSites);
  e.target.checked ? set.add(host) : set.delete(host);
  await chrome.storage.sync.set({ autoSites: [...set] });
  if (e.target.checked && !enabled) btn.click();
};

$("autoAll").onchange = (e) => chrome.storage.sync.set({ autoAll: e.target.checked });
