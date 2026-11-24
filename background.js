// Service worker: gọi Google Translate, cache kết quả, retry khi lỗi mạng.
const cache = new Map(); // key: tl + "\u0001" + text -> translation
const CACHE_MAX = 20000;

function cacheSet(k, v) {
  if (cache.size >= CACHE_MAX) {
    // xoá ~10% mục cũ nhất
    let n = CACHE_MAX / 10;
    for (const key of cache.keys()) { cache.delete(key); if (--n <= 0) break; }
  }
  cache.set(k, v);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchWithRetry(url, opts, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      const res = await fetch(url, { ...opts, signal: ctrl.signal });
      clearTimeout(timer);
      if (res.status === 429 || res.status >= 500) throw new Error("HTTP " + res.status);
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } catch (e) {
      lastErr = e;
      await sleep(500 * Math.pow(2, i));
    }
  }
  throw lastErr;
}

// Dịch nhiều đoạn trong 1 request (endpoint translate_a/t hỗ trợ nhiều tham số q)
async function translateBatchRemote(texts, tl, sl = "auto") {
  const body = new URLSearchParams();
  for (const t of texts) body.append("q", t);
  const url = `https://translate.googleapis.com/translate_a/t?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&format=text`;
  const data = await fetchWithRetry(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
    body
  });
  const pick = (x) => (Array.isArray(x) ? x[0] : x);
  let out;
  if (texts.length === 1) {
    out = [pick(Array.isArray(data) && Array.isArray(data[0]) ? data[0] : data)];
  } else {
    out = Array.isArray(data) ? data.map(pick) : [];
  }
  if (out.length !== texts.length || out.some((s) => typeof s !== "string")) {
    throw new Error("Bad batch response");
  }
  return out;
}

// Fallback: dịch từng đoạn bằng endpoint single
async function translateSingleRemote(text, tl, sl = "auto") {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(text)}`;
  const data = await fetchWithRetry(url, {});
  return (data[0] || []).map((seg) => seg[0] || "").join("") || text;
}

async function translateTexts(texts, tl) {
  const result = new Array(texts.length);
  const missIdx = [];
  texts.forEach((t, i) => {
    const hit = cache.get(tl + "\u0001" + t);
    if (hit !== undefined) result[i] = hit; else missIdx.push(i);
  });
  if (missIdx.length) {
    const miss = missIdx.map((i) => texts[i]);
    let translated;
    try {
      translated = await translateBatchRemote(miss, tl);
    } catch (e) {
      translated = [];
      for (const t of miss) {
        try { translated.push(await translateSingleRemote(t, tl)); }
        catch { translated.push(null); }
      }
    }
    missIdx.forEach((i, j) => {
      const v = translated[j];
      if (typeof v === "string") { cacheSet(tl + "\u0001" + texts[i], v); result[i] = v; }
      else result[i] = null;
    });
  }
  return result;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === "translate") {
    translateTexts(msg.texts, msg.tl)
      .then((r) => sendResponse({ ok: true, result: r }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true; // async
  }
});

// Menu chuột phải
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "pt-page", title: "Dịch / khôi phục trang này", contexts: ["page", "frame"] });
    chrome.contextMenus.create({ id: "pt-sel", title: "Dịch đoạn đã chọn", contexts: ["selection"] });
  });
});

// Đảm bảo content script có mặt trong tab (sau khi cài/reload extension, tab cũ chưa có script)
async function ensureInjected(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "status" }, { frameId: 0 });
    return true;
  } catch {
    try {
      await chrome.scripting.insertCSS({ target: { tabId, allFrames: true }, files: ["content.css"] });
      await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["content.js"] });
      return true;
    } catch { return false; } // trang chrome://, Web Store... không cho chạy script
  }
}

// Gửi lệnh: hỏi trạng thái ở khung chính rồi phát lệnh start/stop rõ ràng cho mọi khung,
// tránh việc mỗi iframe tự "toggle" lệch nhau.
async function sendToTab(tabId, msg) {
  if (!(await ensureInjected(tabId))) return null;
  if (msg.type === "toggle") {
    const st = await chrome.tabs.sendMessage(tabId, { type: "status" }, { frameId: 0 }).catch(() => null);
    const { target } = await chrome.storage.sync.get({ target: "vi" });
    msg = st && st.enabled ? { type: "stop" } : { type: "start", tl: target };
  }
  if (msg.type === "translateSelection") return chrome.tabs.sendMessage(tabId, msg).catch(() => null);
  chrome.tabs.sendMessage(tabId, msg).catch(() => {}); // broadcast tới mọi frame
  return chrome.tabs.sendMessage(tabId, { type: "status" }, { frameId: 0 }).catch(() => null);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === "popupCommand") {
    sendToTab(msg.tabId, msg.cmd).then((st) => sendResponse(st));
    return true;
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab) return;
  if (info.menuItemId === "pt-page") sendToTab(tab.id, { type: "toggle" });
  if (info.menuItemId === "pt-sel") sendToTab(tab.id, { type: "translateSelection", text: info.selectionText });
});

chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd !== "toggle-translate") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab) sendToTab(tab.id, { type: "toggle" });
});
