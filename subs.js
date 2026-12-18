// Dịch + đọc phụ đề video (tách riêng với dịch trang và dịch chat).
// Lấy phụ đề từ DOM của trình phát (YouTube, Bilibili, Netflix...) hoặc từ <track> HTML5,
// dịch sang ngôn ngữ đích, hiện lên video và đọc bằng Kokoro tiếng Việt (offscreen).
(() => {
  if (window.__ptSubsLoaded === chrome.runtime.id && window.__ptSubsAlive && window.__ptSubsAlive()) return;
  if (window.__ptSubsKill) { try { window.__ptSubsKill(); } catch {} }
  window.__ptSubsLoaded = chrome.runtime.id;
  window.__ptSubsAlive = () => { try { return !!chrome.runtime.id; } catch { return false; } };

  // Phần tử chứa chữ phụ đề của từng nền tảng. Lấy textContent của các phần tử khớp, nối lại.
  const SITES = [
    { host: /(^|\.)youtube\.com$/, sel: ".ytp-caption-window-container .ytp-caption-segment", rolling: true },
    { host: /(^|\.)bilibili\.com$/, sel: ".bpx-player-subtitle-panel-text, .bili-subtitle-x-subtitle-panel-text, .bilibili-player-video-subtitle .subtitle-item-text" },
    { host: /(^|\.)netflix\.com$/, sel: ".player-timedtext-text-container" },
    { host: /(^|\.)(primevideo|amazon)\.[a-z.]+$/, sel: ".atvwebplayersdk-captions-text" },
    { host: /(^|\.)disneyplus\.com$/, sel: ".dss-subtitle-renderer-line" },
    { host: /(^|\.)iq\.com$|(^|\.)iqiyi\.com$/, sel: ".iqp-subtitle, [class*='subtitle-text']" },
    { host: /(^|\.)viki\.com$/, sel: ".vjs-text-track-display" },
    { host: /(^|\.)viu\.com$/, sel: ".vjs-text-track-display, .subtitle" },
    { host: /(^|\.)wetv\.vip$|(^|\.)v\.qq\.com$/, sel: ".txp_subtitle, [class*='subtitle']" },
    { host: /(^|\.)youku\.com$/, sel: "#subtitle, .subtitle-text" },
    { host: /(^|\.)twitter\.com$|(^|\.)x\.com$/, sel: "[data-testid='videoPlayer'] [dir='auto'][style*='caption']" },
  ];
  // Dùng chung cho trang khác: video.js, JW Player, Plyr, MediaElement, HTML5 <track> hiển thị bằng ::cue
  const GENERIC = ".vjs-text-track-display div div, .jw-text-track-cue, .plyr__caption, .mejs__captions-text, .shaka-text-container span";

  const site = SITES.find((s) => s.host.test(location.hostname));
  const SEL = site ? site.sel : GENERIC;
  const ROLLING = !!(site && site.rolling);

  let cfg = { subEnabled: false, subTts: true, subShow: true, subHideOrig: true, subVoice: 0, subRate: 1.1, subDuck: 0.5, subEnStyle: "vi", target: "vi", asrDelay: 3 };
  let running = false, timer = null, staleRaw = "", lastRaw = "", rawSince = 0, lastHandled = "", lastSpokenWords = [];
  let overlay = null, overlayHost = null, seq = 0, shownSeq = 0;
  const trCache = new Map(); // text -> Promise<{t, src}>
  const ducked = new WeakMap();

  const alive = () => { try { return !!chrome.runtime.id; } catch { return false; } };
  const norm = (s) => s.replace(/\s+/g, " ").trim();

  function readSubs() {
    const els = document.querySelectorAll(SEL);
    let txt = "";
    for (const el of els) {
      if (el.closest(".pt-sub-overlay")) continue;
      const t = el.innerText || el.textContent || "";
      if (t.trim()) txt += (txt ? " " : "") + t;
    }
    if (txt) return norm(txt);
    // HTML5 <track>: đọc cue đang hiện
    for (const v of document.querySelectorAll("video")) {
      for (const tr of v.textTracks || []) {
        if ((tr.mode === "showing" || tr.mode === "hidden") && tr.activeCues && tr.activeCues.length) {
          return norm(Array.from(tr.activeCues, (c) => (c.text || "").replace(/<[^>]+>/g, "")).join(" "));
        }
      }
    }
    return "";
  }

  function activeVideo() {
    let best = null, area = 0;
    for (const v of document.querySelectorAll("video")) {
      const r = v.getBoundingClientRect(), a = r.width * r.height;
      if (a > area) { area = a; best = v; }
    }
    return best;
  }

  function translate(text) {
    let p = trCache.get(text);
    if (!p) {
      p = chrome.runtime.sendMessage({ type: "translateChat", texts: [text], tl: cfg.target })
        .then((r) => {
          const v = r && r.ok && r.result[0];
          if (!v) throw new Error("dịch lỗi");
          return v;
        })
        .catch(() => { trCache.delete(text); return { t: text, src: "", failed: true }; }); // không lưu lỗi vào cache
      trCache.set(text, p);
      if (trCache.size > 3000) trCache.delete(trCache.keys().next().value);
    }
    return p;
  }

  // YouTube cuộn phụ đề (dòng cũ còn trên màn hình): chỉ lấy phần chữ mới so với lần trước.
  function newPart(text) {
    const words = text.split(" ");
    if (!ROLLING || !lastSpokenWords.length) return text;
    const prev = lastSpokenWords;
    for (let k = Math.min(prev.length, words.length); k > 0; k--) {
      let ok = true;
      for (let i = 0; i < k; i++) if (prev[prev.length - k + i] !== words[i]) { ok = false; break; }
      if (ok) return words.slice(k).join(" ");
    }
    return text;
  }

  function tick() {
    if (!alive()) return stop();
    if (asrOn()) return; // đang nghe tiếng của tab: không dùng phụ đề có sẵn
    if (!document.querySelector("video")) return; // khung không có video
    if (activeVideo()?.seeking) return; // đang tua: đợi tới vị trí mới
    if (cueTick()) return; // đã có file phụ đề -> không cần đọc chữ trên màn hình
    const raw = readSubs();
    const now = performance.now();
    if (raw !== lastRaw) {
      lastRaw = raw; rawSince = now; staleRaw = "";
      if (raw && cfg.target) translate(newPart(raw)); // dịch trước khi phụ đề ổn định -> đỡ trễ
      if (!raw) showText("", ++seq);
      return;
    }
    // Đợi phụ đề đứng yên một chút (YouTube hiện từng từ nên đợi lâu hơn).
    if (!raw || raw === lastHandled || raw === staleRaw || now - rawSince < (ROLLING ? 450 : 60)) return;
    lastHandled = raw;
    const part = newPart(raw);
    lastSpokenWords = raw.split(" ");
    if (part.replace(/[\s\p{P}\p{S}]/gu, "").length) handle(part, ROLLING ? raw : part);
  }

  // Dịch một câu -> {shown, spoken, base}; null nếu dịch lỗi.
  async function prepare(part, display) {
    const base = cfg.target.split("-")[0];
    let [rPart, rDisp] = await Promise.all([translate(part), display === part ? null : translate(display)]);
    if (rPart.failed) rPart = await translate(part); // lỗi tạm thời: thử lại ngay một lần
    if (rPart.failed) return null;                   // vẫn lỗi: bỏ câu này, không đọc chữ gốc sai giọng
    if (rDisp && rDisp.failed) rDisp = null;
    const same = rPart.src && rPart.src.split("-")[0] === base;
    return { shown: same ? "" : (rDisp || rPart).t, spoken: same ? part : rPart.t, base, same: !!same }; // cùng ngôn ngữ đích: không hiện chữ
  }

  async function handle(part, display) {
    const my = ++seq;
    const p = await prepare(part, display);
    if (!p || my < shownSeq) return; // lỗi, hoặc đã có phụ đề mới hơn
    applyHide(p.same);
    showText(p.shown, my);
    speak(p.spoken, p.base);
  }

  function speak(text, base) {
    if (!cfg.subTts || !text) return;
    const v = activeVideo();
    if (v && v.paused) return;
    const rate = cfg.subRate * (v ? Math.min(2, Math.max(0.5, v.playbackRate || 1)) : 1);
    if (base === "vi") {
      chrome.runtime.sendMessage({ type: "subTts", op: "speak", text, voice: cfg.subVoice, rate, enStyle: cfg.subEnStyle })
        .then((r) => { if (r && r.ms > 0) duckFor(r.ms); }).catch(() => {});
    } else if ("speechSynthesis" in window) {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = cfg.target; u.rate = rate;
      u.onstart = () => duckFor(60000);
      u.onend = u.onerror = () => { if (!speechSynthesis.speaking) duckFor(0); };
      if (speechSynthesis.speaking && speechSynthesis.pending) speechSynthesis.cancel();
      speechSynthesis.speak(u);
    }
  }

  function stopSpeech() {
    chrome.runtime.sendMessage({ type: "subTts", op: "stop" }).catch(() => {});
    if ("speechSynthesis" in window) speechSynthesis.cancel();
  }

  // ---------- Hiển thị ----------
  function playerBox(v) {
    let el = v.parentElement;
    for (let i = 0; el && i < 6; i++, el = el.parentElement) {
      const r = el.getBoundingClientRect(), rv = v.getBoundingClientRect();
      if (r.width >= rv.width - 2 && r.height >= rv.height - 2 && getComputedStyle(el).position !== "static") return el;
    }
    return v.parentElement;
  }

  // Dòng cùng ngôn ngữ đích: không phủ chữ dịch và để nguyên phụ đề gốc của trang.
  function applyHide(same) {
    if (running) document.documentElement.classList.toggle("pt-sub-hide", !!(cfg.subHideOrig && cfg.subShow && !same));
  }

  function showText(text, my) {
    if (my < shownSeq) return;
    shownSeq = my;
    if (!cfg.subShow && !asrOn()) text = "";
    const v = activeVideo();
    if (!v && !(asrOn() && asrFrameOk())) return;
    const host = v ? playerBox(v) : (document.body || document.documentElement);
    if (!overlay || overlayHost !== host || !overlay.isConnected) {
      overlay?.remove();
      overlay = document.createElement("div");
      overlay.className = "pt-sub-overlay notranslate" + (v ? "" : " pt-sub-fixed");
      overlay.setAttribute("translate", "no");
      if (v && getComputedStyle(host).position === "static") host.style.position = "relative";
      host.appendChild(overlay);
      overlayHost = host;
    }
    const fs = v ? Math.max(14, Math.min(34, v.getBoundingClientRect().height / 22)) : 22;
    overlay.style.fontSize = fs + "px";
    overlay.style.zIndex = "2147483647"; // trên lớp hình làm trễ (stream-delay.js)
    overlay.textContent = text;
    overlay.hidden = !text;
  }

  // Chỉ giảm âm lượng video trong lúc đang đọc; đọc xong thì trả lại như cũ.
  let unduckTimer = null;
  function duckFor(ms) {
    clearTimeout(unduckTimer);
    if (ms > 0) { duck(true); unduckTimer = setTimeout(() => duck(false), ms + 250); }
    else duck(false);
  }
  function duck(on) {
    if (on && asrOn()) return; // đang nghe tab: offscreen tự giảm âm lượng luồng phát lại, không đụng volume của video
    for (const v of document.querySelectorAll("video")) {
      if (on && running && cfg.subTts && cfg.subDuck < 1) {
        if (!ducked.has(v)) { const orig = v.volume, set = orig * cfg.subDuck; ducked.set(v, { orig, set }); v.volume = set; }
      } else if (ducked.has(v)) {
        const { orig, set } = ducked.get(v);
        ducked.delete(v);
        if (Math.abs(v.volume - set) < 0.01) v.volume = orig; // người dùng tự chỉnh âm lượng trong lúc đọc -> giữ nguyên
      }
    }
  }

  function onMediaEvent(e) {
    if (!running || e.target.tagName !== "VIDEO") return;
    if (e.type === "pause" || e.type === "seeking") { stopSpeech(); duckFor(0); lastSpokenWords = []; lastHandled = ""; cueIdx = -1; }
    if (e.type === "seeking") {
      shownSeq = ++seq;   // bỏ các câu ở vị trí cũ còn đang dịch dở
      staleRaw = lastRaw; // chữ cũ còn sót trên màn hình: không đọc lại
    }
    if (e.type === "seeked") prefetch();
  }

  // ---------- Phụ đề theo file (chạy cả khi tab bị ẩn) ----------
  // subs-hook.js bắt file phụ đề trình phát tải về; ở đây khớp theo video.currentTime.
  let cues = null, cuesKey = "", cueIdx = -1;
  const pageKey = (href = location.href) => {
    const u = new URL(href);
    return u.pathname + "|" + (u.searchParams.get("v") || "") + "|" + (u.searchParams.get("p") || "");
  };
  const ts = (x) => { const m = x.trim().replace(",", ".").split(":").map(Number); return m.reduce((a, b) => a * 60 + b, 0); };

  function parseSubs(url, body) {
    const out = [];
    const t = body.trim();
    try {
      if (t[0] === "{") {
        const j = JSON.parse(t);
        if (Array.isArray(j.body)) for (const c of j.body) out.push({ s: +c.from, e: +c.to, text: c.content }); // Bilibili
        else if (Array.isArray(j.events)) for (const ev of j.events) { // YouTube json3
          if (!ev.segs || ev.aAppend) continue;
          const text = ev.segs.map((x) => x.utf8 || "").join("");
          out.push({ s: ev.tStartMs / 1000, e: (ev.tStartMs + (ev.dDurationMs || 2000)) / 1000, text });
        }
      } else if (t[0] === "<") { // YouTube XML (srv1/srv3)
        const doc = new DOMParser().parseFromString(t, "text/xml");
        for (const n of doc.querySelectorAll("text, p")) {
          const st = n.getAttribute("start") != null ? +n.getAttribute("start") : +n.getAttribute("t") / 1000;
          const du = n.getAttribute("dur") != null ? +n.getAttribute("dur") : +(n.getAttribute("d") || 2000) / 1000;
          const div = document.createElement("div"); div.innerHTML = n.textContent;
          out.push({ s: st, e: st + du, text: div.textContent });
        }
      } else if (/-->/.test(t)) { // WebVTT / SRT
        for (const block of t.split(/\r?\n\r?\n/)) {
          const m = block.match(/([\d:.,]+)\s*-->\s*([\d:.,]+)[^\n]*\n([\s\S]+)/);
          if (m) out.push({ s: ts(m[1]), e: ts(m[2]), text: m[3].replace(/<[^>]+>/g, "") });
        }
      }
    } catch { return null; }
    const list = out.map((c) => ({ ...c, text: norm(c.text || "") }))
      .filter((c) => c.text && isFinite(c.s) && isFinite(c.e)).sort((a, b) => a.s - b.s);
    return list.length ? list : null;
  }

  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data || !e.data.__ptSubs) return;
    const list = parseSubs(e.data.url, e.data.body);
    if (!list) return;
    cues = list; cuesKey = pageKey(e.data.href || location.href); cueIdx = -1;
    if (running) prefetch();
  });

  const cuesValid = () => cues && cuesKey === pageKey();

  // Dịch trước các câu sắp tới theo lô (gần như hết trễ khi tới lúc đọc).
  let prefetchBusy = false;
  async function prefetch() {
    if (prefetchBusy || !cuesValid()) return;
    prefetchBusy = true;
    try {
      const v = activeVideo(), now = v ? v.currentTime : 0;
      const todo = cues.filter((c) => c.e >= now - 1).map((c) => c.text).filter((t) => !trCache.has(t));
      for (let i = 0; i < todo.length && running; i += 40) {
        const chunk = [...new Set(todo.slice(i, i + 40))].filter((t) => !trCache.has(t));
        if (!chunk.length) continue;
        const req = chrome.runtime.sendMessage({ type: "translateChat", texts: chunk, tl: cfg.target }).catch(() => null);
        chunk.forEach((t, k) => {
          const p = req.then((r) => { const x = r && r.ok && r.result[k]; if (!x) throw 0; return x; })
            .catch(() => { trCache.delete(t); return translate(t); }); // lỗi -> dịch lẻ lại
          trCache.set(t, p);
        });
        await req;
      }
    } finally { prefetchBusy = false; }
  }

  function cueTick() {
    if (asrOn()) return true;
    if (!cuesValid()) return false;
    const v = activeVideo();
    if (!v || v.seeking) return true;
    const t = v.currentTime + 0.1; // đọc sớm một chút bù thời gian tổng hợp giọng
    let i = cueIdx >= 0 && cueIdx < cues.length && cues[cueIdx].s <= t ? cueIdx : 0;
    while (i < cues.length - 1 && cues[i + 1].s <= t) i++;
    const c = cues[i];
    const on = c && c.s <= t && t < c.e;
    if (!on) { if (cueIdx !== -1) { cueIdx = -1; showText("", ++seq); } return true; }
    if (i === cueIdx) return true;
    cueIdx = i;
    if (c.text.replace(/[\s\p{P}\p{S}]/gu, "").length) handle(c.text, c.text);
    return true;
  }

  function onTime(e) { if (running && e.target.tagName === "VIDEO" && alive()) cueTick(); }

  function start() {
    if (running) return;
    running = true;
    document.documentElement.classList.toggle("pt-sub-hide", cfg.subHideOrig && cfg.subShow);
    ["pause", "seeking", "seeked"].forEach((t) => document.addEventListener(t, onMediaEvent, true));
    document.addEventListener("timeupdate", onTime, true); // sự kiện media vẫn chạy khi tab ẩn
    window.postMessage({ __ptSubsWant: true }, "*");
    prefetch();
    if (cfg.subTts && cfg.target.split("-")[0] === "vi") chrome.runtime.sendMessage({ type: "subTts", op: "warm" }).catch(() => {});
    timer = setInterval(tick, 80);
  }

  function stop() {
    if (!running) return;
    running = false;
    clearInterval(timer);
    ["pause", "seeking", "seeked"].forEach((t) => document.removeEventListener(t, onMediaEvent, true));
    document.removeEventListener("timeupdate", onTime, true);
    cueIdx = -1;
    document.documentElement.classList.remove("pt-sub-hide");
    overlay?.remove(); overlay = null;
    lastRaw = lastHandled = ""; lastSpokenWords = [];
    clearTimeout(unduckTimer); duck(false);
    try { stopSpeech(); } catch {}
  }

  // Ẩn phụ đề gốc khi đang hiện bản dịch
  const style = document.createElement("style");
  style.textContent = `html.pt-sub-hide :is(${SEL}) { opacity: 0 !important; }
html.pt-sub-hide video::cue { color: transparent !important; background: transparent !important; }`;
  (document.head || document.documentElement).appendChild(style);

  function apply() { stop(); if (cfg.subEnabled) start(); }

  function init() {
    chrome.storage.sync.get(cfg, (s) => { cfg = s; apply(); });
  }
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "sync" || !alive()) return;
    let changed = false;
    for (const k in ch) if (k in cfg) {
      cfg[k] = ch[k].newValue;
      if (k === "asrDelay") { if (cfg.asrDelay == null) cfg.asrDelay = 3; sendDelay(); continue; } // chỉnh độ trễ không cần khởi động lại phụ đề
      changed = true;
    }
    if (changed) { if (ch.target) trCache.clear(); apply(); }
  });
  chrome.runtime.onMessage.addListener((m) => {
    if (m && m.type === "ttsEnds" && running) duckFor(m.ms);
  });
  // ---------- Nghe & tạo phụ đề (ASR) ----------
  // Độc lập với subEnabled: offscreen gửi asrState/asrText qua background tới mọi khung.
  let asrActive = false, asrEpoch = 0, asrPending = 0, interimBusy = false, interimLatest = "", noteTimer = null;
  const asrOn = () => asrActive;
  // Khung có video thì hiện trên video; khung chính không có video (và không có iframe trình phát) thì hiện cố định ở đáy cửa sổ.
  function asrFrameOk() {
    if (activeVideo()) return true;
    if (window !== window.top) return false;
    for (const f of document.querySelectorAll("iframe")) {
      const r = f.getBoundingClientRect();
      if (r.width >= 300 && r.height >= 150) return false;
    }
    return true;
  }
  function asrNote(text, ms) {
    clearTimeout(noteTimer);
    showText(text, ++seq);
    if (ms) noteTimer = setTimeout(() => { if (!interimLatest) showText("", ++seq); }, ms);
  }
  async function asrInterim() {
    if (interimBusy) return;
    interimBusy = true;
    try {
      while (interimLatest && asrActive) {
        const text = interimLatest, epoch = asrEpoch;
        const r = await translate(text);
        if (epoch !== asrEpoch || !asrActive) continue; // đã có câu final / tắt: bỏ kết quả cũ
        if (interimLatest === text) interimLatest = "";
        if (!r.failed) showText(r.t, ++seq);
      }
    } finally { interimBusy = false; }
  }
  function onAsr(m) {
    if (!alive() || !m || (m.type !== "asrState" && m.type !== "asrText")) return;
    if (m.type === "asrState") {
      if (m.state === "off" || m.state === "error") {
        const was = asrActive;
        asrActive = false; asrEpoch++; asrLineEpoch++; interimLatest = "";
        clearTimeout(asrHideTimer); clearChunks(); delayVideoStop(); mediaStop();
        if (!was) return;
        if (m.state === "error" && asrFrameOk()) { asrActive = true; asrNote("Lỗi nhận giọng nói: " + (m.error || ""), 5000); asrActive = false; }
        else { clearTimeout(noteTimer); showText("", ++seq); }
        return;
      }
      if (!asrFrameOk()) return;
      const first = !asrActive;
      asrActive = true; asrTabId = m.tabId != null ? m.tabId : asrTabId;
      if (first) { sendDelay(); delayVideoStart(); mediaStart(); }
      if (m.state === "loading") asrNote("Đang tải model nhận giọng nói… " + (m.progress | 0) + "%");
      else if (m.state === "ready") {
        asrNote("", 0);
        asrReady = true; sendDelay(); showDelayFail();
        if (cfg.subTts && cfg.target.split("-")[0] === "vi") chrome.runtime.sendMessage({ type: "subTts", op: "warm" }).catch(() => {});
      }
      return;
    }
    if (!asrFrameOk()) return;
    asrActive = true; mediaStart();
    clearTimeout(noteTimer);
    const text = norm(m.text || "");
    if (!m.final) return; // chỉ hiện câu đã chốt: bản tạm làm phụ đề nhảy chữ, rối
    asrEpoch++; interimLatest = "";
    const d = Number(m.delay);
    if (m.spokenAt > 0 || m.dur > 0) { // bản mới của offscreen: mọi câu đi qua hàng đợi (chia khúc, giữ thứ tự)
      if (text && /[\p{L}\p{N}]/u.test(text)) {
        if (m.spokenAt > 0 && mediaOn && activeVideo()) queueMediaLine(text, m);
        else queueTimedLine(text, m, d > 0 ? d : 0);
      }
      return;
    }
    // Hết đoạn nói: giữ phụ đề thêm một lúc cho kịp đọc rồi mới xoá (nếu không có câu mới).
    if (!text) {
      const my = seq;
      clearTimeout(noteTimer);
      noteTimer = setTimeout(() => { if (!asrPending && seq === my) showText("", ++seq); }, 2500);
      return;
    }
    asrPending++;
    handle(text, text).finally(() => { asrPending--; });
  }
  chrome.runtime.onMessage.addListener(onAsr);

  // ---------- Làm trễ stream (hình + tiếng) để dịch chuẩn hơn ----------
  // Tiếng: offscreen có DelayNode (nhận trị số qua tin "asrDelay"). Hình: stream-delay.js (__ptDelayStart/__ptDelayStop).
  let asrTabId = null, asrReady = false, delayVideoOn = false, delayFail = false, asrLineEpoch = 0, asrChain = Promise.resolve(), asrHideTimer = null;
  const delaySec = () => { const d = Number(cfg.asrDelay); return isFinite(d) ? Math.max(0, Math.min(5, d)) : 3; };
  function sendDelay() {
    if (!asrActive) return;
    chrome.runtime.sendMessage({ type: "asrDelay", tabId: asrTabId, delay: delaySec() }).catch(() => {});
  }
  function delayVideoStart() {
    if (delayVideoOn || !(delaySec() > 0) || !window.__ptDelayStart) return;
    const v = activeVideo();
    if (!v) return;
    delayVideoOn = true;
    Promise.resolve().then(() => window.__ptDelayStart(v, delaySec())).then((r) => {
      if (r && r.ok === false) { delayVideoOn = false; delayFail = true; if (asrReady) showDelayFail(); }
    }).catch(() => { delayVideoOn = false; });
  }
  function showDelayFail() {
    if (!delayFail || !asrActive) return;
    delayFail = false;
    asrNote("Không làm trễ được hình trên trang này (chỉ trễ tiếng)", 4000);
  }
  function delayVideoStop() {
    delayFail = false; asrReady = false;
    if (delayVideoOn || window.__ptDelayStop) { delayVideoOn = false; try { window.__ptDelayStop && window.__ptDelayStop(); } catch {} }
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Chia câu dịch thành các khúc ngắn (<= tối đa 2 dòng) ngắt ở dấu câu/khoảng trắng.
  function splitLine(text) {
    const cjk = /^(zh|ja|ko)/.test(cfg.target);
    const max = cjk ? 40 : 80;
    if (text.length <= max) return [text];
    const pieces = text.match(/[^,.;:!?，。！？；：、]+[,.;:!?，。！？；：、]*\s*/g) || [text];
    const out = [];
    let cur = "";
    const push = (t) => { t = t.trim(); if (t) out.push(t); };
    for (let p of pieces) {
      while (p.length > max) { // đoạn quá dài không có dấu: cắt ở khoảng trắng gần nhất
        let k = p.lastIndexOf(" ", max);
        if (k < max * 0.4) k = max;
        if (cur) { push(cur); cur = ""; }
        push(p.slice(0, k)); p = p.slice(k);
      }
      if ((cur + p).length > max) { push(cur); cur = p; } else cur += p;
    }
    push(cur);
    return out;
  }

  // ---------- Đồng bộ theo thời điểm media (khớp hình + tiếng kể cả khi tạm dừng / tua) ----------
  // Lịch sử (giờ thật, video.currentTime, đang chạy) để đổi giờ nói (epoch ms) thành thời điểm media.
  let tl = [], seekWall = 0, mediaOn = false, sampleTimer = null, schedTimer = null, pending = [], curLine = null, lastPb = { op: "", at: 0 };
  function sample() {
    const v = activeVideo();
    if (!v) return;
    tl.push({ w: Date.now(), m: v.currentTime, p: !v.paused && !v.seeking && !v.ended, r: v.playbackRate || 1 });
    if (tl.length > 1500) tl.splice(0, 300);
  }
  function toMedia(W) {
    if (!tl.length) return null;
    let lo = 0, hi = tl.length - 1, i = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (tl[mid].w <= W) { i = mid; lo = mid + 1; } else hi = mid - 1; }
    if (i < 0) { const a = tl[0]; return a.p ? a.m - (a.w - W) / 1000 * a.r : a.m; }
    const a = tl[i], b = tl[i + 1];
    if (!a.p) return a.m;
    const lin = a.m + (W - a.w) / 1000 * a.r;
    if (b && b.w > a.w && b.m >= a.m && b.m - a.m < (b.w - a.w) / 1000 * a.r * 2 + 0.5) return a.m + (b.m - a.m) * (W - a.w) / (b.w - a.w);
    return lin;
  }
  // Thời điểm media của khung đang HIỆN (hình trễ nếu có; không thì video.currentTime trừ độ trễ tiếng).
  function displayedTime() {
    const v = activeVideo();
    if (!v) return null;
    const d = window.__ptDelayShownTime && window.__ptDelayShownTime();
    return d != null ? d : v.currentTime - delaySec();
  }
  function sendPlayback(op) {
    const now = Date.now();
    if (lastPb.op === op && now - lastPb.at < 150) return;
    lastPb = { op, at: now };
    chrome.runtime.sendMessage({ type: "asrPlayback", op }).catch(() => {});
  }
  function onAsrMedia(e) {
    if (!asrActive || !alive() || !e.target || e.target.tagName !== "VIDEO" || e.target !== activeVideo()) return;
    sample();
    if (e.type === "pause" || e.type === "ended") { stopSpeech(); duckFor(0); sendPlayback("pause"); }
    else if (e.type === "play" || e.type === "playing") sendPlayback("resume");
    else if (e.type === "seeking") {
      seekWall = Date.now();
      pending = []; curLine = null; asrLineEpoch++; clearChunks(); clearTimeout(asrHideTimer);
      stopSpeech(); duckFor(0);
      showText("", ++seq);
      sendPlayback("flush");
    } else if (e.type === "timeupdate") schedTick();
  }
  function onDelayState(e) {
    const st = e.detail && e.detail.state;
    if (!asrActive) return;
    if (st === "paused") sendPlayback("pause");
    else if (st === "playing") sendPlayback("resume");
    else if (st === "flushed") sendPlayback("flush");
  }
  const MEDIA_EVS = ["pause", "ended", "play", "playing", "seeking", "seeked", "ratechange", "timeupdate", "waiting"];
  function mediaStart() {
    if (mediaOn) return;
    mediaOn = true;
    MEDIA_EVS.forEach((t) => document.addEventListener(t, onAsrMedia, true));
    window.addEventListener("pt-delay-state", onDelayState);
    sample();
    sampleTimer = setInterval(sample, 100);
    schedTimer = setInterval(schedTick, 50);
  }
  function mediaStop() {
    if (!mediaOn) return;
    mediaOn = false;
    MEDIA_EVS.forEach((t) => document.removeEventListener(t, onAsrMedia, true));
    window.removeEventListener("pt-delay-state", onDelayState);
    clearInterval(sampleTimer); clearInterval(schedTimer);
    pending = []; curLine = null; tl = [];
  }

  // Câu ASR theo media: hiện + đọc khi hình đang hiện đã tới đoạn câu được nói.
  function queueMediaLine(text, m) {
    const ms = toMedia(m.spokenAt);
    if (ms == null || m.spokenAt < seekWall) return; // câu nói trước lúc tua: bỏ
    let me = toMedia(m.spokenEndAt > m.spokenAt ? m.spokenEndAt : m.spokenAt + (m.dur > 0 ? m.dur * 1000 : 1500));
    if (me == null || me < ms) me = ms + (m.dur > 0 ? m.dur : 1.5);
    const L = { text, start: ms, end: me, st: 0, p: null, epoch: asrLineEpoch };
    pending.push(L);
    pending.sort((a, b) => a.start - b.start);
    asrPending++;
    prepare(text, text).then((p) => { L.p = p; L.st = p ? 1 : 2; }, () => { L.st = 2; }).finally(() => { asrPending--; schedTick(); });
  }
  function startLine(L) {
    const p = L.p;
    applyHide(p.same);
    const chunks = p.shown ? splitLine(p.shown) : [""];
    const total = chunks.reduce((a, c) => a + c.length, 0) || 1;
    const span = Math.max(L.end - L.start, 1.2 * chunks.length);
    let acc = 0;
    const starts = chunks.map((c) => { const t = L.start + (acc / total) * span; acc += c.length; return t; });
    curLine = { chunks, starts, ci: 0, hideAt: Math.max(L.end + 1.5, L.start + 1.5, starts[starts.length - 1] + 1.5) };
    showText(chunks[0], ++seq);
    speak(p.spoken, p.base);
  }
  function schedTick() {
    if (!asrActive || !mediaOn) return;
    const disp = displayedTime();
    if (disp == null) return;
    if (curLine) {
      let ci = curLine.ci;
      while (ci + 1 < curLine.chunks.length && curLine.starts[ci + 1] <= disp) ci++;
      if (ci !== curLine.ci) { curLine.ci = ci; showText(curLine.chunks[ci], ++seq); }
      if (disp >= curLine.hideAt) { curLine = null; showText("", ++seq); }
    }
    while (pending.length) {
      const L = pending[0];
      if (L.epoch !== asrLineEpoch || L.st === 2) { pending.shift(); continue; }
      if (L.start > disp) break;
      if (L.st === 0) { if (disp - L.start > 4) { pending.shift(); continue; } break; } // đợi dịch xong (tối đa ~4 s)
      pending.shift();
      const n = pending[0];
      if (n && n.st === 1 && n.start <= disp) continue; // đã có câu mới hơn tới giờ: bỏ câu này
      startLine(L);
    }
  }

  // Câu từ ASR (không có video để tính theo media): dịch ngay, hiện + đọc theo giờ thật + độ trễ. Giữ thứ tự.
  // Câu dài chia khúc hiện lần lượt theo thời lượng nói; câu mới thay các khúc còn lại.
  let asrChunkTimers = [], asrLineId = 0;
  const clearChunks = () => { asrChunkTimers.forEach(clearTimeout); asrChunkTimers = []; };
  function queueTimedLine(text, m, d) {
    const epoch = asrLineEpoch;
    const timed = m.spokenAt > 0 && d > 0;
    const showAtFixed = timed ? m.spokenAt + d * 1000 : 0;
    const spokenMs = Math.max(0, (m.dur > 0 ? m.dur : 0) * 1000);
    const prep = prepare(text, text);
    asrPending++;
    asrChain = asrChain.then(async () => {
      try {
        const p = await prep;
        if (epoch !== asrLineEpoch || !p) return;
        const wait = showAtFixed - Date.now();
        if (wait > 0) await sleep(wait);
        if (epoch !== asrLineEpoch || !asrActive) return;
        const t0 = Date.now();
        const chunks = p.shown ? splitLine(p.shown) : [""];
        clearChunks(); clearTimeout(asrHideTimer);
        const myLine = ++asrLineId;
        const live = () => epoch === asrLineEpoch && asrLineId === myLine && asrActive;
        showText(chunks[0], ++seq);
        speak(p.spoken, p.base); // đọc cả câu một lần, ở khúc đầu
        // thời điểm bắt đầu từng khúc: chia theo độ dài, tối thiểu 1.2 s/khúc
        const total = chunks.reduce((a, c) => a + c.length, 0) || 1;
        const span = Math.max(spokenMs, 1200 * chunks.length);
        let off = 0, lastOff = 0;
        chunks.forEach((c, i) => {
          if (i > 0) {
            lastOff = off;
            asrChunkTimers.push(setTimeout(() => { if (live()) showText(c, ++seq); }, off));
          }
          off += Math.max(1200, (c.length / total) * span);
        });
        const endAt = timed ? (m.spokenEndAt || m.spokenAt) + d * 1000 + 1500 : t0 + Math.max(spokenMs, 1500) + 1500;
        const hideAt = Math.max(endAt, t0 + lastOff + 1500);
        asrHideTimer = setTimeout(() => { if (live()) showText("", ++seq); }, Math.max(0, hideAt - Date.now()));
      } catch {} finally { asrPending--; }
    });
  }

  window.__ptSubsKill = () => { asrLineEpoch++; clearTimeout(asrHideTimer); clearChunks(); delayVideoStop(); mediaStop(); stop(); asrActive = false; overlay?.remove(); overlay = null; };
  init();
})();
