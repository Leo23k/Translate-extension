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

// ---------- Dịch chat ----------
const prov = $("provider"), provStatus = $("provStatus");
function showKeyBoxes() {
  $("deeplBox").hidden = prov.value !== "deepl";
  $("msBox").hidden = prov.value !== "microsoft";
}

let testTimer = null;
function testProvider() {
  clearTimeout(testTimer);
  if (prov.value === "google") { provStatus.textContent = ""; return; }
  const hasKey = prov.value === "deepl" ? $("deeplKey").value.trim() : $("msKey").value.trim();
  if (!hasKey) { provStatus.className = "hint bad"; provStatus.textContent = "Chưa có key: đang tạm dùng Google Dịch."; return; }
  provStatus.className = "hint"; provStatus.textContent = "Đang kiểm tra key…";
  testTimer = setTimeout(async () => {
    const r = await chrome.runtime.sendMessage({ type: "testProvider", provider: prov.value }).catch(() => null);
    if (r && r.ok) { provStatus.className = "hint ok"; provStatus.textContent = "✓ Key hoạt động: " + r.result; }
    else {
      const e = (r && r.error) || "";
      provStatus.className = "hint bad";
      provStatus.textContent = /403/.test(e) ? "Đã hết hạn mức miễn phí tháng này: đang dùng Google Dịch, đầu tháng sau tự dùng lại."
        : /401/.test(e) ? "✗ Key hoặc region sai: đang tạm dùng Google Dịch."
        : /429/.test(e) ? "Đang vượt giới hạn mỗi phút: tạm dùng Google Dịch khoảng 1 phút."
        : "✗ Lỗi (" + (e || "không rõ") + "): đang tạm dùng Google Dịch.";
    }
  }, 400);
}

(async () => {
  const c = await chrome.storage.sync.get({ chatEnabled: true, chatMode: "below", provider: "microsoft", deeplKey: "", msKey: "", msRegion: "" });
  $("chatEnabled").checked = c.chatEnabled;
  $("chatMode").value = c.chatMode;
  prov.value = c.provider;
  $("deeplKey").value = c.deeplKey;
  $("msKey").value = c.msKey;
  $("msRegion").value = c.msRegion;
  showKeyBoxes();
  testProvider();
})();

$("chatEnabled").onchange = (e) => chrome.storage.sync.set({ chatEnabled: e.target.checked });
$("chatMode").onchange = (e) => chrome.storage.sync.set({ chatMode: e.target.value });
prov.onchange = async () => { showKeyBoxes(); await chrome.storage.sync.set({ provider: prov.value }); testProvider(); };
for (const id of ["deeplKey", "msKey", "msRegion"]) {
  $(id).onchange = async (e) => { await chrome.storage.sync.set({ [id]: e.target.value.trim() }); testProvider(); };
}

// ---------- Phụ đề video ----------
(async () => {
  const s = await chrome.storage.sync.get({ subEnabled: false, subTts: true, subHideOrig: true, subVoice: 0, subRate: 1.1, subDuck: 0.5, subEnStyle: "vi", asrDelay: 3 });
  $("asrDelay").value = s.asrDelay; $("asrDelayVal").textContent = delayLabel(s.asrDelay);
  $("subEnStyle").value = s.subEnStyle;
  $("subEnabled").checked = s.subEnabled;
  $("subTts").checked = s.subTts;
  $("subHideOrig").checked = s.subHideOrig;
  $("subVoice").value = String(s.subVoice);
  $("subRate").value = s.subRate; $("subRateVal").textContent = s.subRate + "×";
  $("subDuck").value = s.subDuck; $("subDuckVal").textContent = Math.round(s.subDuck * 100) + "%";
})();
$("subEnabled").onchange = async (e) => {
  if (e.target.checked && tab) await send({ type: "status" }); // nạp script vào tab mở từ trước
  chrome.storage.sync.set({ subEnabled: e.target.checked });
};
for (const id of ["subTts", "subHideOrig"]) $(id).onchange = (e) => chrome.storage.sync.set({ [id]: e.target.checked });
$("subVoice").onchange = (e) => chrome.storage.sync.set({ subVoice: Number(e.target.value) });
$("subRate").oninput = (e) => { $("subRateVal").textContent = e.target.value + "×"; };
$("subRate").onchange = (e) => chrome.storage.sync.set({ subRate: Number(e.target.value) });
$("subDuck").oninput = (e) => { $("subDuckVal").textContent = Math.round(e.target.value * 100) + "%"; };
$("subDuck").onchange = (e) => chrome.storage.sync.set({ subDuck: Number(e.target.value) });
const delayLabel = (v) => Number(v) > 0 ? v + " giây" : "tắt";
$("asrDelay").oninput = (e) => { $("asrDelayVal").textContent = delayLabel(e.target.value); };
$("asrDelay").onchange = (e) => chrome.storage.sync.set({ asrDelay: Number(e.target.value) });
$("subEnStyle").onchange = (e) => chrome.storage.sync.set({ subEnStyle: e.target.value });

// ---------- Nghe & tạo phụ đề ----------
let asrOnThisTab = false;
function renderAsr(st) {
  const mine = !!(st && st.active && tab && st.tabId === tab.id);
  asrOnThisTab = mine;
  $("asrBtn").textContent = mine ? "Dừng nghe" : "Bắt đầu nghe tab này";
  $("asrBtn").className = mine ? "off" : "";
  let t = "Tắt";
  if (st && st.active) {
    if (!mine) t = "Đang nghe một tab khác";
    else t = st.state === "loading" ? "Đang tải model… " + (st.progress | 0) + "%" : st.state === "ready" ? "Đang nghe" : "Đang khởi động…";
  }
  $("asrStatus").textContent = t;
}
async function pollAsr() {
  const st = await chrome.runtime.sendMessage({ type: "asrStatus" }).catch(() => null);
  renderAsr(st);
}
$("asrBtn").onclick = async () => {
  $("asrErr").textContent = ""; $("asrErr").style.cssText = "color:#dc2626;font-size:12px;margin-top:8px";
  if (!tab) return;
  let r;
  if (asrOnThisTab) r = await chrome.runtime.sendMessage({ type: "asrStop", tabId: tab.id }).catch(() => null);
  else {
    try {
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id }); // cần thao tác của người dùng
      r = await chrome.runtime.sendMessage({ type: "asrStart", tabId: tab.id, streamId });
    } catch (e) { r = { ok: false, error: e.message || String(e) }; }
  }
  if (r && r.ok === false) $("asrErr").textContent = "Lỗi: " + (r.error || "không bắt được âm thanh tab này");
  pollAsr();
};
pollAsr();
setInterval(pollAsr, 1000);
