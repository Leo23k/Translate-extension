// Service worker: gọi dịch vụ dịch, cache kết quả, retry khi lỗi mạng.
// - Dịch trang: Google Dịch (miễn phí, không cần key).
// - Dịch chat: dùng dịch vụ người dùng chọn (Google / DeepL Free / Microsoft Azure Free), lỗi thì quay về Google.

const cache = new Map(); // key -> {t, src}
const CACHE_MAX = 30000;

function cacheSet(k, v) {
  if (cache.size >= CACHE_MAX) {
    let n = CACHE_MAX / 10;
    for (const key of cache.keys()) { cache.delete(key); if (--n <= 0) break; }
  }
  cache.set(k, v);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJSON(url, opts = {}, tries = 3, timeout = 15000) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeout);
      const res = await fetch(url, { ...opts, signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) {
        const err = new Error("HTTP " + res.status);
        err.status = res.status;
        // Lỗi key/quota/ngôn ngữ không hỗ trợ: không thử lại
        if (res.status >= 400 && res.status < 500 && res.status !== 429) { err.fatal = true; throw err; }
        throw err;
      }
      return await res.json();
    } catch (e) {
      lastErr = e;
      if (e.fatal || i === tries - 1) break;
      await sleep(400 * Math.pow(2, i));
    }
  }
  throw lastErr;
}

// ---------------- Google ----------------
async function googleBatch(texts, tl, fast) {
  const body = new URLSearchParams();
  for (const t of texts) body.append("q", t);
  const url = `https://translate.googleapis.com/translate_a/t?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&format=text`;
  const data = await fetchJSON(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
    body
  }, fast ? 2 : 3, fast ? 6000 : 15000);
  const pick = (x) => Array.isArray(x) ? { t: x[0], src: x[1] || "" } : { t: x, src: "" };
  let out;
  if (texts.length === 1) out = [pick(Array.isArray(data) && Array.isArray(data[0]) ? data[0] : data)];
  else out = Array.isArray(data) ? data.map(pick) : [];
  if (out.length !== texts.length || out.some((o) => typeof o.t !== "string")) throw new Error("Bad batch response");
  return out;
}

async function googleSingle(text, tl) {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(text)}`;
  const data = await fetchJSON(url);
  return { t: (data[0] || []).map((seg) => seg[0] || "").join("") || text, src: data[2] || "" };
}

async function google(texts, tl, fast) {
  try { return await googleBatch(texts, tl, fast); }
  catch {
    const out = [];
    for (const t of texts) { try { out.push(await googleSingle(t, tl)); } catch { out.push(null); } }
    return out;
  }
}

// ---------------- DeepL (API Free: 500.000 ký tự/tháng) ----------------
const DEEPL_MAP = { "zh-CN": "ZH-HANS", "zh-TW": "ZH-HANT", "en": "EN-US", "pt": "PT-BR", "no": "NB" };
async function deepl(texts, tl, key) {
  const host = key.trim().endsWith(":fx") ? "api-free.deepl.com" : "api.deepl.com";
  const data = await fetchJSON(`https://${host}/v2/translate`, {
    method: "POST",
    headers: { "Authorization": "DeepL-Auth-Key " + key.trim(), "Content-Type": "application/json" },
    body: JSON.stringify({ text: texts, target_lang: DEEPL_MAP[tl] || tl.toUpperCase() })
  }, 2, 8000);
  return data.translations.map((x) => ({ t: x.text, src: (x.detected_source_language || "").toLowerCase() }));
}

// ---------------- Microsoft Azure Translator (Free F0: 2 triệu ký tự/tháng) ----------------
const MS_MAP = { "zh-CN": "zh-Hans", "zh-TW": "zh-Hant", "no": "nb", "sr": "sr-Cyrl" };
async function microsoft(texts, tl, key, region) {
  const headers = { "Ocp-Apim-Subscription-Key": key.trim(), "Content-Type": "application/json" };
  if (region && region.trim()) headers["Ocp-Apim-Subscription-Region"] = region.trim();
  const data = await fetchJSON(
    `https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&to=${encodeURIComponent(MS_MAP[tl] || tl)}`,
    { method: "POST", headers, body: JSON.stringify(texts.map((t) => ({ Text: t }))) }, 2, 8000);
  return data.map((x) => ({ t: x.translations[0].text, src: (x.detectedLanguage && x.detectedLanguage.language) || "" }));
}

// ---------------- Điều phối ----------------
let settings = { provider: "microsoft", deeplKey: "", msKey: "", msRegion: "", keepTerms: [], keepDefaults: true };
// ---------------- Thuật ngữ giữ nguyên (không dịch) ----------------
// Từ lóng game/stream, tên riêng... được thay bằng token "XQ<n>X" trước khi gửi (Google/Microsoft/DeepL đều giữ nguyên
// token chữ+số này, đã thử với Google), dịch xong thì đổi lại về từ gốc.
const DEFAULT_KEEP = [
  "GG", "GGWP", "gg", "ggs", "clutch", "carry", "buff", "nerf", "meta", "combo", "skin", "rank", "ranked", "lag", "ping",
  "FPS", "AFK", "NPC", "DPS", "HP", "MP", "XP", "tank", "support", "jungle", "jungler", "ADC", "mid", "top lane", "bot lane",
  "noob", "newbie", "pro", "boss", "raid", "loot", "spawn", "respawn", "headshot", "one-shot", "OP", "MVP", "PvP", "PvE",
  "KDA", "stream", "streamer", "livestream", "chat", "sub", "subs", "donate", "mod", "emote", "VOD", "clip",
  "POG", "Pog", "PogChamp", "poggers", "KEKW", "LUL", "LULW", "OMEGALUL", "monkaS", "monkaW", "Sadge", "Copium", "pepega",
  "W", "L", "ratio", "based", "cringe", "xQc", "Kappa", "PepeLaugh", "EZ", "Clap", "Jebaited", "widepeepoHappy", "peepoHappy",
  "GGEZ", "BM", "toxic", "troll", "smurf", "tilt", "tilted", "gank", "snipe", "sniper", "camp",
  "hacker", "hacks", "aimbot", "wallhack", "ult", "cooldown", "crit", "AOE", "DOT", "HOT", "RNG",
  "MMO", "MMORPG", "RPG", "FPS", "MOBA", "RTS", "ELO", "MMR", "LoL", "CSGO", "CS2", "Valorant", "Fortnite",
  "Minecraft", "Dota", "Twitch", "YouTube", "Kick", "Discord", "TikTok", "Steam", "speedrun", "speedrunner", "any%", "WR", "PB",
  "DLC", "hotfix", "devs", "lore", "waifu", "simp", "sus", "pog", "GOAT", "IRL", "TTS", "BRB", "LMAO",
  "LOL", "OMG", "WTF", "IMO", "AMA", "TL;DR"
];

let glossaryVer = 0;
let glossary = null; // {re, map} hoặc null nếu rỗng
const PH_RE = /XQ\s*([0-9\uFF10-\uFF19]{1,3})\s*X/gi;

function glossaryTerms() {
  const list = [];
  if (settings.keepDefaults !== false) list.push(...DEFAULT_KEEP);
  if (Array.isArray(settings.keepTerms)) list.push(...settings.keepTerms);
  return [...new Set(list.map((x) => String(x).trim()).filter(Boolean))];
}

function buildGlossary() {
  glossaryVer++;
  cache.clear();
  const terms = glossaryTerms();
  if (!terms.length) { glossary = null; return; }
  const map = new Map(); // chữ thường -> {cs, exact:Set}
  for (const t of terms) {
    const k = t.toLowerCase().replace(/\s+/g, " ");
    const cs = /^[A-Z0-9]{1,4}$/.test(t); // viết hoa ngắn: phân biệt hoa/thường
    let e = map.get(k);
    if (!e) map.set(k, e = { cs: true, exact: new Set() });
    e.exact.add(t);
    if (!cs) e.cs = false;
  }
  const keys = [...map.keys()].sort((a, b) => b.length - a.length);
  const esc = keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+"));
  // Biên từ chỉ xét chữ Latin/số, để vẫn khớp khi sát chữ Hán/Nhật ("被nerf了")
  const L = "A-Za-z0-9_\\u00C0-\\u024F\\u1E00-\\u1EFF";
  glossary = { map, re: new RegExp(`(?<![${L}])(?:${esc.join("|")})(?![${L}])`, "gi") };
}

// -> null (không có gì cần giữ) | {masked, terms}
function protectText(text) {
  if (!glossary) return null;
  const terms = [];
  const masked = text.replace(glossary.re, (m) => {
    const e = glossary.map.get(m.toLowerCase().replace(/\s+/g, " "));
    if (!e || (e.cs && !e.exact.has(m))) return m;
    terms.push(m);
    return `XQ${terms.length}X`;
  });
  return terms.length ? { masked, terms } : null;
}

function restoreText(t, terms) {
  return t.replace(PH_RE, (m, n) => {
    const i = parseInt(n.replace(/[\uFF10-\uFF19]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFF10 + 48)), 10);
    return terms[i - 1] != null ? terms[i - 1] : ""; // token mất/lạ: bỏ, không bao giờ hiện token thô
  });
}

// Chỉ còn thuật ngữ + dấu câu/khoảng trắng -> khỏi gửi đi dịch
function onlyTerms(masked) {
  return !/[\p{L}\p{N}]/u.test(masked.replace(PH_RE, ""));
}

chrome.storage.sync.get(settings, (s) => { settings = s; buildGlossary(); });
chrome.storage.onChanged.addListener((ch) => {
  for (const k of Object.keys(settings)) if (ch[k]) settings[k] = ch[k].newValue;
  if (ch.keepTerms || ch.keepDefaults) buildGlossary();
});

async function callProvider(provider, texts, tl, fast) {
  if (provider === "deepl" && settings.deeplKey) return deepl(texts, tl, settings.deeplKey);
  if (provider === "microsoft" && settings.msKey) return microsoft(texts, tl, settings.msKey, settings.msRegion);
  return google(texts, tl, fast);
}

// Khi DeepL/Microsoft hết hạn mức hoặc lỗi key: tạm khoá, chuyển sang Google cho tới khi hết hạn khoá.
// 403 = hết hạn mức tháng -> khoá tới đầu tháng sau; 429 = vượt giới hạn/phút -> khoá 60 giây;
// 401 = sai key -> khoá cho tới khi đổi key. Lỗi mạng khác -> khoá 30 giây.
let blocked = { provider: "", until: 0, reason: "" };
chrome.storage.local.get({ ptBlocked: blocked }, (s) => { blocked = s.ptBlocked; });

function nextMonthUTC() {
  const d = new Date();
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

function blockProvider(provider, err) {
  const st = err && err.status;
  let until, reason;
  if (st === 403) { until = nextMonthUTC(); reason = "quota"; }
  else if (st === 429) { until = Date.now() + 60000; reason = "rate"; }
  else if (st === 401) { until = Infinity; reason = "key"; }
  else { until = Date.now() + 30000; reason = "error"; }
  blocked = { provider, until: until === Infinity ? 8.64e15 : until, reason };
  chrome.storage.local.set({ ptBlocked: blocked });
}

function isBlocked(provider) {
  return blocked.provider === provider && Date.now() < blocked.until;
}

chrome.storage.onChanged.addListener((ch, area) => {
  if (area === "sync" && (ch.msKey || ch.msRegion || ch.deeplKey || ch.provider)) {
    blocked = { provider: "", until: 0, reason: "" };
    chrome.storage.local.set({ ptBlocked: blocked });
  }
});

async function translate(texts, tl, { fast = false } = {}) {
  let provider = settings.provider;
  const hasKey = (provider === "microsoft" && settings.msKey) || (provider === "deepl" && settings.deeplKey);
  if (!hasKey || isBlocked(provider)) provider = "google";
  const prefix = provider + "\u0001" + tl + "\u0001g" + glossaryVer + "\u0001";
  const result = new Array(texts.length);
  const missIdx = [];
  const prot = []; // i -> {masked, terms} | null
  texts.forEach((t, i) => {
    const hit = cache.get(prefix + t);
    if (hit) { result[i] = hit; return; }
    const p = protectText(t);
    if (p && onlyTerms(p.masked)) { result[i] = { t, src: "" }; return; } // toàn thuật ngữ: giữ nguyên
    prot[i] = p;
    missIdx.push(i);
  });
  if (missIdx.length) {
    const miss = missIdx.map((i) => (prot[i] ? prot[i].masked : texts[i]));
    let out;
    try { out = await callProvider(provider, miss, tl, fast); }
    catch (e) {
      if (provider === "google") out = [];
      else { // DeepL/MS lỗi hoặc hết hạn mức -> khoá tạm và dùng Google
        blockProvider(provider, e);
        try { out = await google(miss, tl, fast); } catch { out = []; }
      }
    }
    missIdx.forEach((i, j) => {
      let v = out[j];
      if (v && typeof v.t === "string") {
        if (prot[i]) v = { t: restoreText(v.t, prot[i].terms), src: v.src };
        cacheSet(prefix + texts[i], v); result[i] = v;
      } else result[i] = null;
    });
  }
  return result;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  if (msg.type === "translate") { // dịch trang: trả về mảng chuỗi
    translate(msg.texts, msg.tl)
      .then((r) => sendResponse({ ok: true, result: r.map((x) => (x ? x.t : null)) }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg.type === "translateChat") { // dịch chat: trả về [{t, src}]
    translate(msg.texts, msg.tl, { fast: true })
      .then((r) => sendResponse({ ok: true, result: r }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg.type === "keepDefaults") { sendResponse({ ok: true, list: DEFAULT_KEEP }); return; }
  if (msg.type === "testProvider") {
    chrome.storage.sync.get(settings).then((s) => { settings = s; return callProvider(msg.provider, ["Hello, how are you?"], "vi", true); })
      .then((r) => sendResponse({ ok: true, result: r[0] && r[0].t, blocked: isBlocked(msg.provider) ? blocked.reason : "" }))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }
});

// ---------------- TTS phụ đề (offscreen document chạy Kokoro) ----------------
let offscreenReady = null;
function ensureOffscreen() {
  if (offscreenReady) return offscreenReady;
  offscreenReady = (async () => {
    const has = await chrome.offscreen.hasDocument?.().catch(() => false);
    if (!has) await chrome.offscreen.createDocument({
      url: "offscreen.html", reasons: ["AUDIO_PLAYBACK", "USER_MEDIA"],
      justification: "Đọc phụ đề bằng giọng Kokoro tiếng Việt và nhận giọng nói từ âm thanh tab",
    }).catch((e) => { if (!/single offscreen/i.test(String(e))) throw e; }); // đã có sẵn -> dùng luôn
  })();
  offscreenReady.catch(() => { offscreenReady = null; });
  return offscreenReady;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === "ttsEnds") { // offscreen -> tab: thời gian còn đọc
    chrome.tabs.sendMessage(msg.tabId, msg).catch(() => {});
    return;
  }
  if (!msg || msg.type !== "subTts") return;
  ensureOffscreen()
    .then(() => chrome.runtime.sendMessage({ ...msg, type: "tts", tabId: sender.tab && sender.tab.id }))
    .then((r) => sendResponse(r || { ok: true }))
    .catch((e) => { offscreenReady = null; sendResponse({ ok: false, error: String(e) }); });
  return true;
});

// ---------------- Menu chuột phải / phím tắt ----------------
// Sau khi cài/cập nhật/reload extension, script cũ trong các tab đang mở đã "chết":
// nạp lại ngay để không phải tải lại trang.
async function reinjectAll() {
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] }).catch(() => []);
  for (const t of tabs) {
    if (t.discarded) continue;
    chrome.scripting.insertCSS({ target: { tabId: t.id, allFrames: true }, files: ["content.css"] }).catch(() => {});
    chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ["content.js", "chat.js", "stream-delay.js", "subs.js"] }).catch(() => {});
  }
}

chrome.runtime.onInstalled.addListener(() => {
  reinjectAll();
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
      await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["content.js", "chat.js", "stream-delay.js", "subs.js"] });
      return true;
    } catch { return false; } // trang chrome://, Web Store... không cho chạy script
  }
}

// Gửi lệnh: hỏi trạng thái ở khung chính rồi phát lệnh start/stop rõ ràng cho mọi khung.
async function sendToTab(tabId, msg) {
  if (!(await ensureInjected(tabId))) return null;
  if (msg.type === "toggle") {
    const st = await chrome.tabs.sendMessage(tabId, { type: "status" }, { frameId: 0 }).catch(() => null);
    const { target } = await chrome.storage.sync.get({ target: "vi" });
    msg = st && st.enabled ? { type: "stop" } : { type: "start", tl: target };
  }
  if (msg.type === "translateSelection") return chrome.tabs.sendMessage(tabId, msg).catch(() => null);
  chrome.tabs.sendMessage(tabId, msg).catch(() => {});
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
  if (cmd === "toggle-asr") {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return;
    const st = await asrStatus();
    if (st.active && st.tabId === tab.id) { await asrStop(tab.id); return; }
    try {
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
      await asrStart(tab.id, streamId);
    } catch (e) {
      chrome.tabs.sendMessage(tab.id, { type: "asrState", tabId: tab.id, state: "error", error: "Không bắt được âm thanh tab: " + (e.message || e) }).catch(() => {});
    }
    return;
  }
  if (cmd === "toggle-subs") {
    const { subEnabled } = await chrome.storage.sync.get({ subEnabled: false });
    chrome.storage.sync.set({ subEnabled: !subEnabled });
    return;
  }
  if (cmd !== "toggle-translate") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab) sendToTab(tab.id, { type: "toggle" });
});

// ---------------- Nghe & tạo phụ đề (ASR trong offscreen) ----------------
let asrTabId = null;

async function asrStart(tabId, streamId) {
  await ensureInjected(tabId);
  await ensureOffscreen();
  const { subDuck } = await chrome.storage.sync.get({ subDuck: 0.5 });
  asrTabId = tabId;
  return chrome.runtime.sendMessage({ type: "asr", op: "start", tabId, streamId, duck: subDuck });
}
async function asrStop(tabId) {
  if (asrTabId === tabId) asrTabId = null;
  const has = await chrome.offscreen.hasDocument?.().catch(() => false);
  if (!has) return { ok: true };
  return chrome.runtime.sendMessage({ type: "asr", op: "stop", tabId }).catch(() => ({ ok: true }));
}
async function asrStatus() {
  const has = await chrome.offscreen.hasDocument?.().catch(() => false);
  if (!has) return { active: false, tabId: null, state: "off", progress: 0 };
  const r = await chrome.runtime.sendMessage({ type: "asr", op: "status" }).catch(() => null);
  return r || { active: false, tabId: null, state: "off", progress: 0 };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  if (msg.type === "asrStart") {
    asrStart(msg.tabId, msg.streamId).then((r) => sendResponse(r || { ok: true }))
      .catch((e) => { offscreenReady = null; sendResponse({ ok: false, error: String(e.message || e) }); });
    return true;
  }
  if (msg.type === "asrStop") { asrStop(msg.tabId).then((r) => sendResponse(r || { ok: true })); return true; }
  if (msg.type === "asrStatus") { asrStatus().then(sendResponse); return true; }
  if ((msg.type === "asrText" || msg.type === "asrState") && msg.tabId != null && !sender.tab) {
    if (msg.type === "asrState" && (msg.state === "off" || msg.state === "error") && asrTabId === msg.tabId) asrTabId = null;
    chrome.tabs.sendMessage(msg.tabId, msg).catch(() => {}); // mọi khung; subs.js tự quyết định
  }
});

chrome.tabs.onRemoved.addListener((tabId) => { if (asrTabId === tabId) asrStop(tabId); });
