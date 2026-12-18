// stream-delay.js — hiển thị <video> trễ D giây (khớp với audio đã trễ ở offscreen).
// API: __ptDelayStart(video, sec) -> Promise<{ok,error?}>, __ptDelayStop(), __ptDelayActive()
(() => {
  if (window.__ptDelayStart) return;

  let S = null; // trạng thái phiên đang chạy

  const emit = (state) => { try { window.dispatchEvent(new CustomEvent('pt-delay-state', { detail: { state } })); } catch (_) {} };
  // Đồng hồ "hiệu dụng": đứng yên khi video tạm dừng (phần đệm D giây giữ nguyên, chạy tiếp sau khi tiếp tục).
  const effNow = (st) => (st.pauseStart != null ? st.pauseStart : performance.now()) - st.accum;
  function syncPause(st) {
    const p = !!st.video.paused;
    if (p && st.pauseStart == null) { st.pauseStart = performance.now(); emit('paused'); }
    else if (!p && st.pauseStart != null) { st.accum += performance.now() - st.pauseStart; st.pauseStart = null; emit('playing'); }
  }

  const warn = (...a) => console.warn('[pt-delay]', ...a);

  async function pickEncoderConfig(w, h) {
    const bases = [
      { codec: 'vp8' },
      { codec: 'avc1.42001f', avc: { format: 'annexb' } },
    ];
    for (const b of bases) {
      for (const hw of ['prefer-hardware', 'no-preference']) {
        const cfg = Object.assign({
          width: w, height: h, bitrate: 4_000_000, framerate: 30,
          latencyMode: 'realtime', hardwareAcceleration: hw,
        }, b);
        try {
          const r = await VideoEncoder.isConfigSupported(cfg);
          if (r && r.supported) return r.config || cfg;
        } catch (_) {}
      }
    }
    return null;
  }

  function fitSize(w, h) {
    const maxW = 1280;
    if (w > maxW) { h = Math.round(h * maxW / w); w = maxW; }
    w = Math.max(2, w & ~1); h = Math.max(2, h & ~1);
    return [w, h];
  }

  async function start(video, delaySec) {
    if (S) stop();
    if (!video || !(video instanceof HTMLVideoElement)) return { ok: false, error: 'no-video' };
    if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined' ||
        typeof MediaStreamTrackProcessor === 'undefined' || !video.captureStream) {
      return { ok: false, error: 'unsupported' };
    }
    const D = Math.max(0.5, Math.min(30, +delaySec || 3)) * 1000;
    const st = {
      video, D, stopped: false, origOpacity: video.style.opacity, origOpacityPrio: video.style.getPropertyPriority('opacity'),
      canvas: null, ctx: null, enc: null, dec: null, reader: null, stream: null,
      chunks: [], capTimes: new Map(), decoderConfig: null, decConfigured: false, needKey: true,
      lastKeyAt: -1e9, encW: 0, encH: 0, gen: 0, firstDrawn: false, lastFrameTs: 0,
      ro: null, timers: [], listeners: [], raf: 0, canvasW: 0, canvasH: 0, lastFrame: null,
      pauseStart: null, accum: 0, shownM: null, decMeta: new Map(),
    };
    S = st;

    // Lấy track
    try {
      if (!await openCapture(st)) { stop(); return { ok: false, error: 'no-video-track' }; }
    } catch (e) { stop(); return { ok: false, error: 'capture: ' + (e && e.message || e) }; }

    // Canvas overlay
    const cv = document.createElement('canvas');
    cv.setAttribute('data-pt-delay', '1');
    cv.style.cssText = 'position:absolute;pointer-events:none;background:#000;z-index:auto;margin:0;padding:0;border:0;';
    video.insertAdjacentElement('afterend', cv);
    st.canvas = cv; st.ctx = cv.getContext('2d');
    video.style.setProperty('opacity', '0', 'important');
    layout(st);
    drawPlaceholder(st);

    // Sự kiện
    const on = (t, ev, fn) => { t.addEventListener(ev, fn); st.listeners.push([t, ev, fn]); };
    const reset = () => resetPipeline(st);
    on(video, 'seeking', reset);
    on(video, 'pause', () => syncPause(st));
    on(video, 'play', () => syncPause(st));
    on(video, 'playing', () => syncPause(st));
    on(video, 'emptied', () => recapture(st));
    on(video, 'loadstart', () => recapture(st));
    on(document, 'fullscreenchange', () => layout(st));
    on(window, 'resize', () => layout(st));
    st.ro = new ResizeObserver(() => layout(st));
    st.ro.observe(video);

    st.timers.push(setInterval(() => periodic(st), 400));
    st.timers.push(setInterval(() => tick(st), 40)); // dự phòng khi tab ẩn (rAF dừng)
    const loop = () => { if (st.stopped) return; tick(st); st.raf = requestAnimationFrame(loop); };
    st.raf = requestAnimationFrame(loop);

    pump(st, st.gen);
    return { ok: true };
  }

  async function openCapture(st) {
    const stream = st.video.captureStream();
    let track = stream.getVideoTracks()[0];
    if (!track) {
      // video chưa có track ngay — đợi chút
      for (let i = 0; i < 20 && !track && !st.stopped; i++) {
        await new Promise(r => setTimeout(r, 100));
        track = stream.getVideoTracks()[0];
      }
    }
    if (!track) return false;
    st.stream = stream;
    st.track = track;
    st.reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    return true;
  }

  function closeEncDec(st) {
    try { st.enc && st.enc.state !== 'closed' && st.enc.close(); } catch (_) {}
    try { st.dec && st.dec.state !== 'closed' && st.dec.close(); } catch (_) {}
    st.enc = null; st.dec = null; st.decConfigured = false;
  }

  function resetPipeline(st) {
    if (st.stopped) return;
    st.gen++;
    closeEncDec(st);
    st.chunks.length = 0; st.capTimes.clear();
    st.decoderConfig = null; st.needKey = true; st.firstDrawn = false;
    st.encW = st.encH = 0; st.lastKeyAt = -1e9;
    st.shownM = null; st.decMeta.clear();
    emit('flushed');
    if (st.lastFrame) { try { st.lastFrame.close(); } catch (_) {} st.lastFrame = null; }
    drawPlaceholder(st);
    pump(st, st.gen); // vòng đọc cũ tự thoát vì gen đổi — mở lại nếu cần
  }

  async function recapture(st) {
    if (st.stopped || st.recapturing) return;
    st.recapturing = true;
    try {
      st.gen++;
      try { st.reader && st.reader.cancel(); } catch (_) {}
      st.reader = null;
      await new Promise(r => setTimeout(r, 300));
      if (st.stopped) return;
      if (!await openCapture(st)) { warn('mất track video'); return stop(); }
      resetPipeline(st);
    } catch (e) { warn('recapture', e); stop(); }
    finally { st.recapturing = false; }
  }

  async function ensureEncoder(st, frame) {
    const [w, h] = fitSize(frame.displayWidth || frame.codedWidth, frame.displayHeight || frame.codedHeight);
    if (st.enc && st.encW === w && st.encH === h) return true;
    if (st.enc) { // kích thước đổi
      closeEncDec(st); st.chunks.length = 0; st.capTimes.clear(); st.needKey = true; st.decoderConfig = null;
    }
    const cfg = await pickEncoderConfig(w, h);
    if (!cfg) throw new Error('no-encoder');
    const gen = st.gen;
    const enc = new VideoEncoder({
      output: (chunk, meta) => {
        if (st.stopped || st.enc !== enc || gen !== st.gen) return;
        if (meta && meta.decoderConfig && !st.decoderConfig) st.decoderConfig = meta.decoderConfig;
        const t = st.capTimes.get(chunk.timestamp);
        st.capTimes.delete(chunk.timestamp);
        st.chunks.push({ chunk, t: t != null ? t.t : effNow(st), m: t != null ? t.m : null });
      },
      error: (e) => { warn('encoder', e); stop(); },
    });
    enc.configure(cfg);
    st.enc = enc; st.encW = w; st.encH = h; st.encCfg = cfg;
    return true;
  }

  async function pump(st, gen) {
    const reader = st.reader;
    if (!reader) return;
    try {
      while (!st.stopped && gen === st.gen) {
        const { value: frame, done } = await reader.read();
        if (done || !frame) break;
        if (st.stopped || gen !== st.gen) { frame.close(); break; }
        try {
          if (st.pauseStart != null) { frame.close(); continue; } // video đang tạm dừng: không có hình mới
          const now = effNow(st);
          if (st.enc && st.enc.encodeQueueSize > 5) { frame.close(); continue; } // encoder trễ → bỏ frame
          await ensureEncoder(st, frame);
          if (gen !== st.gen) { frame.close(); break; }
          const key = now - st.lastKeyAt >= 1000;
          if (key) st.lastKeyAt = now;
          st.capTimes.set(frame.timestamp, { t: now, m: st.video.currentTime });
          st.enc.encode(frame, { keyFrame: key });
        } finally { try { frame.close(); } catch (_) {} }
      }
    } catch (e) {
      if (!st.stopped && gen === st.gen) { warn('capture loop', e); stop(); }
    }
  }

  function ensureDecoder(st) {
    if (st.dec && st.dec.state !== 'closed') return true;
    if (!st.decoderConfig) return false;
    const dec = new VideoDecoder({
      output: (frame) => {
        if (st.stopped || st.dec !== dec) { frame.close(); return; }
        drawFrame(st, frame);
        frame.close();
      },
      error: (e) => { warn('decoder', e); stop(); },
    });
    dec.configure(st.decoderConfig);
    st.dec = dec; st.needKey = true;
    return true;
  }

  function tick(st) {
    if (st.stopped) return;
    syncPause(st);
    if (st.pauseStart != null) return; // đang tạm dừng: đóng băng hình trễ
    const limit = effNow(st) - st.D;
    const q = st.chunks;
    if (!q.length || q[0].t > limit) { if (!st.firstDrawn) drawPlaceholder(st); return; }
    if (!ensureDecoder(st)) return;
    // Quá tải decoder → nhảy tới key tiếp theo
    if (st.dec.decodeQueueSize > 8) st.needKey = true;
    while (q.length && q[0].t <= limit) {
      const { chunk, m } = q.shift();
      if (st.needKey) {
        if (chunk.type !== 'key') continue;
        st.needKey = false;
      }
      if (m != null) { if (st.decMeta.size > 400) st.decMeta.clear(); st.decMeta.set(chunk.timestamp, m); }
      try { st.dec.decode(chunk); } catch (e) { warn('decode', e); stop(); return; }
    }
    // Giữ tối đa ~D+2s (phòng khi tick bị trễ nặng)
    const maxAge = st.D + 2000, now = effNow(st);
    while (q.length > 1 && now - q[0].t > maxAge) { q.shift(); st.needKey = true; }
  }

  // ---- Vẽ / bố cục ----
  function layout(st) {
    if (st.stopped || !st.canvas) return;
    const v = st.video, cv = st.canvas;
    if (!v.isConnected) return stop();
    if (cv.previousSibling !== v && v.nextSibling !== cv && cv.parentNode !== v.parentNode) {
      v.insertAdjacentElement('afterend', cv);
    }
    const r = v.getBoundingClientRect();
    const op = cv.offsetParent;
    let left, top;
    if (!op || op === document.body || op === document.documentElement) {
      const bs = getComputedStyle(document.body).position;
      if (bs === 'static' || !op) { left = r.left + scrollX; top = r.top + scrollY; }
      else { const o = op.getBoundingClientRect(); left = r.left - o.left - op.clientLeft; top = r.top - o.top - op.clientTop; }
    } else {
      const o = op.getBoundingClientRect();
      left = r.left - o.left - op.clientLeft + op.scrollLeft;
      top = r.top - o.top - op.clientTop + op.scrollTop;
    }
    cv.style.left = left + 'px'; cv.style.top = top + 'px';
    cv.style.width = r.width + 'px'; cv.style.height = r.height + 'px';
    const dpr = Math.min(devicePixelRatio || 1, 2);
    let cw = Math.max(2, Math.round(r.width * dpr)), ch = Math.max(2, Math.round(r.height * dpr));
    if (cw > 1920) { ch = Math.round(ch * 1920 / cw); cw = 1920; }
    if (cw !== st.canvasW || ch !== st.canvasH) {
      st.canvasW = cv.width = cw; st.canvasH = cv.height = ch;
      redraw(st);
    }
  }

  function periodic(st) {
    if (st.stopped) return;
    if (!st.video.isConnected) return stop();
    layout(st);
    if (st.video.style.opacity !== '0') st.video.style.setProperty('opacity', '0', 'important');
  }

  function drawFrame(st, frame) {
    const cv = st.canvas; if (!cv) return;
    const ctx = st.ctx, cw = cv.width, ch = cv.height;
    const fw = frame.displayWidth || frame.codedWidth, fh = frame.displayHeight || frame.codedHeight;
    const s = Math.min(cw / fw, ch / fh);
    const dw = fw * s, dh = fh * s;
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(frame, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
    st.firstDrawn = true;
    const mt = st.decMeta.get(frame.timestamp);
    if (mt !== undefined) { st.shownM = mt; st.decMeta.delete(frame.timestamp); }
    // giữ bản sao để vẽ lại khi resize (ImageBitmap nhẹ hơn giữ VideoFrame của decoder)
    if (st.lastFrame) { try { st.lastFrame.close(); } catch (_) {} st.lastFrame = null; }
    if (!st.lastBmpPending) {
      st.lastBmpPending = true;
      createImageBitmap(frame).then(b => {
        st.lastBmpPending = false;
        if (st.stopped) { b.close(); return; }
        if (st.lastBmp) st.lastBmp.close();
        st.lastBmp = b;
      }).catch(() => { st.lastBmpPending = false; });
    }
  }

  function redraw(st) {
    if (st.firstDrawn && st.lastBmp) {
      const cv = st.canvas, ctx = st.ctx, cw = cv.width, ch = cv.height, b = st.lastBmp;
      const s = Math.min(cw / b.width, ch / b.height);
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cw, ch);
      ctx.drawImage(b, (cw - b.width * s) / 2, (ch - b.height * s) / 2, b.width * s, b.height * s);
    } else drawPlaceholder(st);
  }

  function drawPlaceholder(st) {
    const cv = st.canvas; if (!cv || st.firstDrawn) return;
    const ctx = st.ctx, cw = cv.width, ch = cv.height;
    ctx.fillStyle = '#111'; ctx.fillRect(0, 0, cw, ch);
    ctx.fillStyle = 'rgba(255,255,255,.75)';
    ctx.font = Math.max(12, Math.round(cw / 48)) + 'px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('Đang làm trễ hình ' + (st.D / 1000) + ' s để dịch chuẩn hơn…', cw / 2, ch / 2);
  }

  function stop() {
    const st = S; if (!st) return;
    S = null; st.stopped = true; st.gen++; st.shownM = null;
    try { cancelAnimationFrame(st.raf); } catch (_) {}
    st.timers.forEach(clearInterval);
    st.listeners.forEach(([t, ev, fn]) => t.removeEventListener(ev, fn));
    try { st.ro && st.ro.disconnect(); } catch (_) {}
    try { st.reader && st.reader.cancel(); } catch (_) {}
    closeEncDec(st);
    st.chunks.length = 0;
    try { st.lastBmp && st.lastBmp.close(); } catch (_) {}
    try { st.canvas && st.canvas.remove(); } catch (_) {}
    try {
      if (st.origOpacity) st.video.style.setProperty('opacity', st.origOpacity, st.origOpacityPrio);
      else st.video.style.removeProperty('opacity');
    } catch (_) {}
  }

  window.__ptDelayStart = (video, sec) => start(video, sec).catch(e => { stop(); return { ok: false, error: String(e && e.message || e) }; });
  window.__ptDelayStop = stop;
  window.__ptDelayActive = () => !!S;
  // Thời điểm media (video.currentTime của nguồn) của khung đang hiện; null nếu chưa chạy/chưa có khung.
  window.__ptDelayShownTime = () => (S && S.shownM != null ? S.shownM : null);
})();
