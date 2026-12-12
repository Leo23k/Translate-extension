(() => {
  // Khi extension được reload/cập nhật, script cũ trên trang bị "mồ côi" (mất kết nối).
  // Cho phép script mới chạy lại; script cũ tự dừng khi phát hiện mất kết nối.
  if (window.__pageTranslatorLoaded === chrome.runtime.id && window.__ptAlive && window.__ptAlive()) return;
  if (window.__ptKill) { try { window.__ptKill(); } catch {} }
  window.__pageTranslatorLoaded = chrome.runtime.id;
  window.__ptAlive = () => { try { return !!chrome.runtime.id; } catch { return false; } };

  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "CODE", "PRE", "SVG", "MATH",
    "CANVAS", "VIDEO", "AUDIO", "IFRAME", "OBJECT", "TEMPLATE", "KBD", "SAMP", "VAR"]);
  const ATTRS = ["placeholder", "title", "alt", "aria-label"];
  const BATCH_ITEMS = 50, BATCH_CHARS = 4500, CONCURRENCY = 4;

  let enabled = false;
  let target = "vi";

  const origText = new WeakMap();   // TextNode -> original text
  const ourText = new WeakMap();    // TextNode -> text we wrote (để bỏ qua mutation do mình gây ra)
  const origAttr = new WeakMap();   // Element -> {attr: original}
  const touchedNodes = new Set();   // để khôi phục
  const touchedEls = new Set();
  const memo = new Map();           // text -> translated (theo phiên & ngôn ngữ hiện tại)

  // ---------- Tiện ích ----------
  const meaningful = (s) => {
    const t = s.trim();
    if (t.length < 1 || t.length > 5000) return false;
    // bỏ qua chuỗi chỉ gồm số, ký hiệu, emoji, khoảng trắng
    return /[\p{L}]/u.test(t);
  };

  function isSkippable(el) {
    for (let e = el; e && e.nodeType === 1; e = e.parentElement || (e.getRootNode && e.getRootNode().host)) {
      if (SKIP_TAGS.has(e.tagName)) return true;
      if (e.isContentEditable) return true;
      if (e.classList && (e.classList.contains("notranslate") || e.classList.contains("pt-tooltip"))) return true;
      if (e.getAttribute && e.getAttribute("translate") === "no") return true;
    }
    return false;
  }

  // ---------- Hàng đợi dịch ----------
  let pending = new Map(); // text -> [{apply(fn)}]
  let flushTimer = null;
  let active = 0;
  const queue = [];

  function request(text, apply) {
    const key = text.trim();
    if (memo.has(key)) { apply(memo.get(key)); return; }
    let list = pending.get(key);
    if (!list) { list = []; pending.set(key, list); }
    list.push(apply);
    if (!flushTimer) flushTimer = setTimeout(flush, 120);
  }

  function flush() {
    flushTimer = null;
    const entries = [...pending.entries()];
    pending = new Map();
    let batch = [], chars = 0;
    for (const e of entries) {
      if (batch.length && (batch.length >= BATCH_ITEMS || chars + e[0].length > BATCH_CHARS)) {
        queue.push(batch); batch = []; chars = 0;
      }
      batch.push(e); chars += e[0].length;
    }
    if (batch.length) queue.push(batch);
    pump();
  }

  function pump() {
    while (active < CONCURRENCY && queue.length) {
      const batch = queue.shift();
      active++;
      const lang = target;
      sendTranslate(batch.map((e) => e[0]), lang)
        .then((res) => {
          if (!enabled || lang !== target) return;
          const failed = [];
          batch.forEach((e, i) => {
            const [text, applies] = e;
            const tr = res && res[i];
            if (typeof tr !== "string") { failed.push(e); return; }
            memo.set(text, tr);
            applies.forEach((fn) => { try { fn(tr); } catch {} });
          });
          // Lỗi mạng / dịch vụ tạm từ chối: thử lại sau (1.5s, 3s, 6s, 12s) thay vì bỏ qua vĩnh viễn.
          const tries = (batch.tries || 0) + 1;
          if (failed.length && tries <= 4 && __ptAlive()) {
            failed.tries = tries;
            setTimeout(() => { if (enabled && lang === target) { queue.push(failed); pump(); } }, 1500 * 2 ** (tries - 1));
          }
        })
        .finally(() => { active--; pump(); });
    }
  }

  function sendTranslate(texts, tl) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: "translate", texts, tl }, (resp) => {
          if (chrome.runtime.lastError || !resp || !resp.ok) return resolve(null);
          resolve(resp.result);
        });
      } catch { if (!__ptAlive()) stop(); resolve(null); } // extension bị reload -> context invalid, dừng script cũ
    });
  }

  // ---------- Sửa font ----------
  // Nhiều trang Trung/Nhật (Douyin...) dùng font CJK không có chữ có dấu tiếng Việt,
  // trình duyệt fallback từng ký tự sang font khác -> chữ bị giãn "T ì m", tràn và đè nhau.
  // Đặt font Latin đầy đủ lên trước, giữ font gốc phía sau; thu gọn letter-spacing.
  const fontFixed = new Map(); // Element -> {ff, ls} inline gốc
  const LATIN_FONTS = '"Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", ';
  function fixFont(el) {
    if (!el || fontFixed.has(el)) return;
    const cs = getComputedStyle(el);
    if (/icon|iconfont|awesome|material/i.test(cs.fontFamily)) return;
    fontFixed.set(el, { ff: el.style.getPropertyValue("font-family"), ffp: el.style.getPropertyPriority("font-family"),
      ls: el.style.getPropertyValue("letter-spacing"), lsp: el.style.getPropertyPriority("letter-spacing") });
    el.style.setProperty("font-family", LATIN_FONTS + cs.fontFamily, "important");
    if (parseFloat(cs.letterSpacing) > 1) el.style.setProperty("letter-spacing", "normal", "important");
  }
  function unfixFonts() {
    for (const [el, s] of fontFixed) {
      el.style.removeProperty("font-family"); el.style.removeProperty("letter-spacing");
      if (s.ff) el.style.setProperty("font-family", s.ff, s.ffp);
      if (s.ls) el.style.setProperty("letter-spacing", s.ls, s.lsp);
    }
    fontFixed.clear();
  }

  // ---------- Dịch node ----------
  function translateTextNode(node) {
    const cur = node.data;
    if (ourText.get(node) === cur) return; // do mình viết
    if (!meaningful(cur)) return;
    const parent = node.parentElement;
    if (!parent || isSkippable(parent)) return;

    origText.set(node, cur);
    touchedNodes.add(node);
    const lead = cur.match(/^\s*/)[0], trail = cur.match(/\s*$/)[0];
    request(cur, (tr) => {
      if (!enabled || node.data !== cur) return; // node đã thay đổi trong lúc chờ
      const out = lead + tr + trail;
      ourText.set(node, out);
      node.data = out;
      fixFont(parent);
    });
  }

  function translateAttrs(el) {
    if (isSkippable(el) && !(el.tagName === "TEXTAREA" || el.tagName === "INPUT")) return;
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (!v || !meaningful(v)) continue;
      let store = origAttr.get(el);
      if (store && store["__our_" + a] === v) continue;
      if (!store) { store = {}; origAttr.set(el, store); }
      store[a] = v;
      touchedEls.add(el);
      request(v, (tr) => {
        if (!enabled || el.getAttribute(a) !== v) return;
        store["__our_" + a] = tr;
        el.setAttribute(a, tr);
      });
    }
    if (el.tagName === "INPUT" && /^(button|submit|reset)$/i.test(el.type) && meaningful(el.value)) {
      const v = el.value;
      let store = origAttr.get(el) || {};
      if (store.__our_value === v) return;
      store.value = v; origAttr.set(el, store); touchedEls.add(el);
      request(v, (tr) => { if (enabled && el.value === v) { store.__our_value = tr; el.value = tr; } });
    }
  }

  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) { translateTextNode(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1) {
      if (SKIP_TAGS.has(root.tagName) || root.classList.contains("pt-tooltip")) return;
      translateAttrs(root);
      if (root.shadowRoot) walk(root.shadowRoot);
    }
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (n.nodeType === 1) {
          if (SKIP_TAGS.has(n.tagName) || n.classList.contains("notranslate") || n.classList.contains("pt-tooltip")) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    let n;
    while ((n = tw.nextNode())) {
      if (n.nodeType === 3) translateTextNode(n);
      else {
        translateAttrs(n);
        if (n.shadowRoot) { observe(n.shadowRoot); walk(n.shadowRoot); }
      }
    }
  }

  // ---------- Theo dõi DOM động (SPA: Douyin, TikTok...) ----------
  const dirty = new Set();
  let dirtyTimer = null;
  const observers = [];

  function onMutations(muts) {
    if (!enabled) return;
    for (const m of muts) {
      if (m.type === "childList") m.addedNodes.forEach((n) => dirty.add(n));
      else if (m.type === "characterData") dirty.add(m.target);
      else if (m.type === "attributes") dirty.add(m.target);
    }
    if (!dirtyTimer) dirtyTimer = setTimeout(processDirty, 200);
  }

  function processDirty() {
    dirtyTimer = null;
    const nodes = [...dirty]; dirty.clear();
    for (const n of nodes) {
      if (!n.isConnected) continue;
      if (n.nodeType === 1 && dirty.size === 0) walk(n);
      else if (n.nodeType === 3) translateTextNode(n);
      else walk(n);
    }
  }

  function observe(root) {
    const mo = new MutationObserver(onMutations);
    mo.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    observers.push(mo);
  }

  // ---------- Bật / tắt ----------
  function start() {
    if (enabled) return;
    enabled = true;
    memo.clear();
    document.documentElement.setAttribute("data-pt-translated", target);
    walk(document.body || document.documentElement);
    if (document.title && meaningful(document.title)) {
      const t = document.title;
      origTitle = origTitle || t;
      request(t, (tr) => { if (enabled) document.title = tr; });
    }
    observe(document.documentElement);
  }

  let origTitle = null;

  function stop() {
    if (!enabled) return;
    enabled = false;
    observers.splice(0).forEach((o) => o.disconnect());
    clearTimeout(flushTimer); flushTimer = null; pending.clear(); queue.length = 0; dirty.clear();
    for (const n of touchedNodes) {
      const o = origText.get(n);
      if (o !== undefined && n.isConnected && ourText.get(n) === n.data) n.data = o;
    }
    for (const el of touchedEls) {
      const s = origAttr.get(el);
      if (!s) continue;
      for (const a of ATTRS) if (s[a] !== undefined && el.getAttribute(a) === s["__our_" + a]) el.setAttribute(a, s[a]);
      if (s.value !== undefined && el.value === s.__our_value) el.value = s.value;
      origAttr.delete(el);
    }
    touchedNodes.clear(); touchedEls.clear();
    unfixFonts();
    if (origTitle) { document.title = origTitle; origTitle = null; }
    document.documentElement.removeAttribute("data-pt-translated");
  }

  function restart() { stop(); start(); }
  window.__ptKill = stop;

  // ---------- Dịch đoạn chọn (tooltip) ----------
  let tip = null;
  function showTooltip(text, x, y) {
    if (!tip) {
      tip = document.createElement("div");
      tip.className = "pt-tooltip notranslate";
      document.documentElement.appendChild(tip);
      document.addEventListener("mousedown", (e) => { if (tip && !tip.contains(e.target)) tip.style.display = "none"; }, true);
    }
    tip.textContent = "Đang dịch…";
    tip.style.display = "block";
    tip.style.left = Math.min(x, window.innerWidth - 340) + "px";
    tip.style.top = (y + 12) + "px";
    sendTranslate([text], target).then((r) => {
      tip.textContent = r && r[0] ? r[0] : "Không dịch được (kiểm tra mạng).";
    });
  }

  let lastMouse = { x: 100, y: 100 };
  document.addEventListener("mouseup", (e) => { lastMouse = { x: e.clientX, y: e.clientY }; }, true);

  // ---------- Giao tiếp ----------
  chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
    if (!msg) return;
    if (msg.type === "start") target = msg.tl || target;
    if (msg.type === "toggle") { enabled ? stop() : start(); sendResponse({ enabled }); }
    else if (msg.type === "start") { target = msg.tl || target; enabled ? restart() : start(); sendResponse({ enabled }); }
    else if (msg.type === "stop") { stop(); sendResponse({ enabled }); }
    else if (msg.type === "status") sendResponse({ enabled, target });
    else if (msg.type === "translateSelection") {
      if (window !== window.top && !document.hasFocus()) return;
      showTooltip(msg.text, lastMouse.x, lastMouse.y);
    }
  });

  chrome.storage.onChanged.addListener((ch) => {
    if (ch.target) {
      target = ch.target.newValue || "vi";
      if (enabled) restart();
    }
  });

  // Tự động dịch theo cài đặt
  chrome.storage.sync.get({ target: "vi", autoSites: [], autoAll: false }, (cfg) => {
    target = cfg.target;
    const host = location.hostname;
    if (cfg.autoAll || cfg.autoSites.includes(host)) {
      const go = () => setTimeout(start, 300);
      document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", go) : go();
    }
  });
})();
