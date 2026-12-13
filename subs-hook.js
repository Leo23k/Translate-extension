// Chạy trong MAIN world từ document_start: bắt file phụ đề mà trình phát tải về
// (Bilibili JSON, YouTube timedtext, WebVTT/SRT) rồi chuyển cho subs.js qua postMessage.
// Nhờ có cả file + thời gian, phụ đề vẫn dịch/đọc được khi tab bị ẩn (trình phát ngừng vẽ chữ).
(() => {
  if (window.__ptSubsHook) return;
  window.__ptSubsHook = true;
  const RE = /\/api\/timedtext|\/bfs\/(ai_)?subtitle\/|aisubtitle\.hdslb\.com|subtitle[^?]*\.json|\.vtt(\?|$)|\.srt(\?|$)|\.webvtt(\?|$)/i;
  const kept = []; // giữ vài file gần nhất: subs.js nạp sau (document_idle) sẽ xin lại
  const post = (url, body) => {
    if (!body || body.length > 5e6) return;
    const m = { __ptSubs: true, url: String(url), body, href: location.href };
    kept.push(m); if (kept.length > 4) kept.shift();
    window.postMessage(m, "*");
  };
  window.addEventListener("message", (e) => {
    if (e.source === window && e.data && e.data.__ptSubsWant) for (const m of kept) window.postMessage(m, "*");
  });

  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    const p = origFetch.apply(this, arguments);
    try {
      const url = typeof input === "string" ? input : input && input.url;
      if (url && RE.test(url)) p.then((r) => r.clone().text()).then((t) => post(url, t)).catch(() => {});
    } catch {}
    return p;
  };

  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      if (url && RE.test(String(url))) {
        this.addEventListener("load", () => {
          try {
            const t = this.responseType === "" || this.responseType === "text" ? this.responseText
              : this.responseType === "json" ? JSON.stringify(this.response) : "";
            post(url, t);
          } catch {}
        });
      }
    } catch {}
    return origOpen.apply(this, arguments);
  };
})();
