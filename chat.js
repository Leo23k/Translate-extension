// Dịch chat livestream: chỉ dịch tin nhắn chat, hiện bản dịch ngay dưới/cạnh tin gốc.
// Tối ưu độ trễ: gửi gần như tức thì (gom 40ms), ưu tiên tin mới nhất, bỏ tin cũ khi chat quá nhanh.
(() => {
  // Bản cũ (sau khi reload/cập nhật extension) đã chết thì tắt nó và chạy bản mới.
  if (window.__ptChatLoaded === chrome.runtime.id && window.__ptChatAlive && window.__ptChatAlive()) return;
  if (window.__ptChatKill) { try { window.__ptChatKill(); } catch {} }
  window.__ptChatLoaded = chrome.runtime.id;
  window.__ptChatAlive = () => { try { return !!chrome.runtime.id; } catch { return false; } };

  // Mỗi nền tảng: host + selector phần NỘI DUNG tin nhắn (không gồm tên người gửi)
  const SITES = [
    { name: "YouTube", host: /(^|\.)youtube\.com$/, path: /^\/live_chat/,
      msg: "yt-live-chat-text-message-renderer #message, yt-live-chat-paid-message-renderer #message" },
    { name: "Twitch", host: /(^|\.)twitch\.tv$/,
      msg: '[data-a-target="chat-line-message-body"], .seventv-chat-message-body, .chat-line__message-container .message' },
    { name: "Kick", host: /(^|\.)kick\.com$/,
      msg: "#chatroom-messages .chat-entry-content, [data-chat-entry] .chat-entry-content, #chatroom-messages div[data-index] span.font-normal" },
    { name: "TikTok", host: /(^|\.)tiktok\.com$/,
      msg: '[data-e2e="chat-message"] [data-e2e="chat-message-content"], [data-e2e="chat-message"] div.w-full > span:last-child' },
    { name: "Douyin", host: /(^|\.)douyin\.com$/,
      msg: ".webcast-chatroom___content-with-emoji-text, [class*='webcast-chatroom___content-with-emoji-text']" },
    { name: "Bilibili", host: /(^|\.)bilibili\.com$/,
      msg: ".chat-item.danmaku-item .danmaku-item-right" },
    { name: "Trovo", host: /(^|\.)trovo\.live$/, msg: ".message-comp .content" },
    { name: "Huya", host: /(^|\.)huya\.com$/, msg: "#chat-room__list .msg" },
    { name: "Douyu", host: /(^|\.)douyu\.com$/, msg: ".Barrage-content" },
    { name: "Rumble", host: /(^|\.)rumble\.com$/, msg: ".chat-history--message" }
  ];

  const site = SITES.find((s) => s.host.test(location.hostname) && (!s.path || s.path.test(location.pathname)));
  if (!site) return;

  let cfg = { chatEnabled: true, chatMode: "below", target: "vi" };
  let running = false;
  let observer = null;
  const MAX_QUEUE = 40;       // chat quá nhanh -> bỏ bớt tin cũ chưa dịch
  const FLUSH_MS = 40;
  const CONCURRENCY = 3;

  const baseLang = (l) => (l || "").toLowerCase().split(/[-_]/)[0];

  const meaningful = (s) => {
    const t = s.trim();
    return t.length >= 2 && t.length <= 1000 && /\p{L}{2,}/u.test(t);
  };

  // Lấy chữ của tin nhắn, bỏ ảnh/emote
  function getText(el) {
    let s = "";
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) s += c.data;
        else if (c.nodeType === 1 && !c.classList.contains("pt-chat-tr")) {
          if (c.tagName === "IMG") continue;
          walk(c);
        }
      }
    };
    walk(el);
    return s.replace(/\s+/g, " ").trim();
  }

  // ---------- Hàng đợi ----------
  let queue = [];       // [{el, text}]
  let timer = null;
  let active = 0;

  function enqueue(el, text) {
    queue.push({ el, text });
    if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);
    if (!timer) timer = setTimeout(flush, FLUSH_MS);
  }

  function flush() {
    timer = null;
    while (active < CONCURRENCY && queue.length) {
      const batch = queue.splice(-20); // ưu tiên tin mới nhất
      send(batch);
    }
    if (queue.length && !timer) timer = setTimeout(flush, FLUSH_MS);
  }

  function send(batch) {
    active++;
    const tl = cfg.target;
    const texts = [...new Set(batch.map((b) => b.text))];
    try {
      chrome.runtime.sendMessage({ type: "translateChat", texts, tl }, (resp) => {
        active--;
        const ok = !chrome.runtime.lastError && resp && resp.ok;
        const map = new Map(ok ? texts.map((t, i) => [t, resp.result[i]]) : []);
        const retry = [];
        for (const b of batch) {
          const r = map.get(b.text);
          if (r) render(b.el, b.text, r, tl);
          else if ((b.tries || 0) < 2) { b.tries = (b.tries || 0) + 1; retry.push(b); }
        }
        // Lỗi tạm thời: thử lại 1 lần sau 1s (chỉ tin còn trên màn hình)
        if (retry.length) setTimeout(() => {
          if (!running || cfg.target !== tl) return;
          queue.push(...retry.filter((b) => b.el.isConnected));
          if (!timer) timer = setTimeout(flush, FLUSH_MS);
        }, 1000);
        flush();
      });
    } catch { active--; if (!window.__ptChatAlive()) stop(); } // extension bị reload
  }

  // ---------- Hiển thị ----------
  function render(el, text, res, tl) {
    if (!running || !res || !el.isConnected || el.dataset.ptChatSrc !== text) return;
    const tr = (res.t || "").trim();
    if (!tr || baseLang(res.src) === baseLang(tl) || tr.toLowerCase() === text.toLowerCase()) return; // đã đúng ngôn ngữ
    let span = el.querySelector(":scope > .pt-chat-tr") || (el.nextElementSibling && el.nextElementSibling.classList.contains("pt-chat-tr") ? el.nextElementSibling : null);
    if (!span) {
      span = document.createElement("span");
      span.className = "pt-chat-tr notranslate";
      span.setAttribute("translate", "no");
      el.appendChild(span);
    }
    span.textContent = tr;
    span.title = text + (res.src ? `  [${res.src}]` : "");
    if (cfg.chatMode === "replace" && !el.style.getPropertyValue("--pt-chat-fs")) {
      el.style.setProperty("--pt-chat-fs", getComputedStyle(el).fontSize);
    }
    span.classList.toggle("pt-chat-replace", cfg.chatMode === "replace");
    el.classList.toggle("pt-chat-hide-orig", cfg.chatMode === "replace");
  }

  // ---------- Theo dõi tin mới ----------
  function handle(el) {
    const text = getText(el);
    if (el.dataset.ptChatSrc === text) return;
    el.dataset.ptChatSrc = text;
    el.classList.add("notranslate"); // để trình dịch trang không đụng vào chat
    const old = el.querySelector(":scope > .pt-chat-tr");
    if (old) old.remove();
    el.classList.remove("pt-chat-hide-orig");
    if (meaningful(text)) enqueue(el, text);
  }

  function scan(root) {
    if (root.nodeType !== 1) return;
    if (root.matches && root.matches(site.msg)) handle(root);
    root.querySelectorAll && root.querySelectorAll(site.msg).forEach(handle);
  }

  let pendingNodes = [];
  let raf = 0;
  function onMut(muts) {
    for (const m of muts) {
      if (m.type === "childList") {
        for (const n of m.addedNodes) {
          if (n.nodeType === 1 && !n.classList.contains("pt-chat-tr")) pendingNodes.push(n);
          else if (n.nodeType === 3 && n.parentElement) pendingNodes.push(n.parentElement);
        }
      } else if (m.type === "characterData" && m.target.parentElement) pendingNodes.push(m.target.parentElement);
    }
    // setTimeout thay vì requestAnimationFrame: rAF bị dừng khi tab/khung bị ẩn
    if (!raf) raf = setTimeout(() => {
      raf = 0;
      const nodes = pendingNodes; pendingNodes = [];
      for (const n of nodes) {
        if (!n.isConnected) continue;
        const msgEl = n.closest && n.closest(site.msg);
        if (msgEl) handle(msgEl); else scan(n);
      }
    }, 16);
  }

  function start() {
    if (running) return;
    running = true;
    document.documentElement.classList.add("pt-chat-on");
    scanRecent();
    observer = new MutationObserver(onMut);
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }

  // Lúc bật: chỉ dịch ~30 tin gần nhất, không dịch cả lịch sử
  function scanRecent() {
    const all = document.querySelectorAll(site.msg);
    for (let i = Math.max(0, all.length - 30); i < all.length; i++) handle(all[i]);
  }

  function stop() {
    running = false;
    if (observer) observer.disconnect();
    observer = null;
    queue = [];
    document.documentElement.classList.remove("pt-chat-on");
    document.querySelectorAll(".pt-chat-tr").forEach((s) => s.remove());
    document.querySelectorAll(".pt-chat-hide-orig").forEach((e) => e.classList.remove("pt-chat-hide-orig"));
    document.querySelectorAll("[data-pt-chat-src]").forEach((e) => { delete e.dataset.ptChatSrc; });
  }

  function apply() { cfg.chatEnabled ? (stop(), start()) : stop(); }

  chrome.storage.sync.get(cfg, (s) => { cfg = s; if (cfg.chatEnabled) start(); });
  chrome.storage.onChanged.addListener((ch) => {
    let changed = false;
    for (const k of Object.keys(cfg)) if (ch[k]) { cfg[k] = ch[k].newValue; changed = true; }
    if (ch.provider || ch.deeplKey || ch.msKey) changed = true;
    if (changed) apply();
  });
  window.__ptChatKill = stop;
})();
