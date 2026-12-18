// Offscreen document: chạy Kokoro-Vietnamese-Lite (ONNX/WASM) và phát âm thanh.
// Nhận {type:"tts", op:"speak"|"stop"|"warm"} từ background.
const SR = 24000;
let engine = null; // Promise<{session, dict, vocab}>
let ctx = null;
let gen = 0;            // tăng mỗi lần stop -> huỷ các câu đang chờ
const queue = [];       // [{text, voice, rate, gen}]
let busy = false;
let playingUntil = 0;   // ctx.currentTime khi câu đang phát kết thúc
const live = new Set(); // mọi AudioBufferSourceNode đang phát hoặc đã xếp lịch

function loadEngine() {
  if (engine) return engine;
  engine = (async () => {
    ort.env.wasm.numThreads = 1; // offscreen không cross-origin-isolated
    ort.env.wasm.proxy = false;
    ort.env.wasm.wasmPaths = chrome.runtime.getURL("tts/");
    const [model, dictBuf, config] = await Promise.all([
      fetch("tts/kokoro_vi_lite.onnx").then((r) => r.arrayBuffer()),
      fetch("tts/sea_g2p.bin").then((r) => r.arrayBuffer()),
      fetch("tts/config.json").then((r) => r.json()),
    ]);
    const session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
    const dict = new KokoroFE.SeaDictionary(new Uint8Array(dictBuf));
    const e = { session, dict, vocab: config.vocab };
    await synth(e, "xin chào", 0, 1).catch(() => {}); // làm nóng
    return e;
  })();
  engine.catch(() => { engine = null; });
  return engine;
}

// Đổi từ tiếng Anh thông dụng sang cách đọc kiểu Việt (cụm nhiều từ trước, rồi từ đơn).
const EN_KEYS = Object.keys(EN_VI).sort((a, b) => b.length - a.length)
  .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[ -]/g, "[\\s-]+"));
const EN_RE = new RegExp(`(?<![\\p{L}\\p{N}])(${EN_KEYS.join("|")})(?![\\p{L}\\p{N}])`, "giu");
function viStyle(text) {
  return text.replace(EN_RE, (m) => {
    const k = m.toLowerCase().replace(/\s+/g, " ");
    return EN_VI[k] ?? EN_VI[k.replace(/-/g, " ")] ?? EN_VI[k.replace(/ /g, "-")] ?? m;
  });
}

async function synth(e, text, voice, speed, enStyle = "vi") {
  if (enStyle === "vi") text = viStyle(text);
  const { chunks } = KokoroFE.phonemizeChunks(text, e.dict, e.vocab);
  const parts = [];
  for (const c of chunks) {
    const tk = c.tokens;
    const out = await e.session.run({
      input_ids: new ort.Tensor("int64", BigInt64Array.from(tk, BigInt), [1, tk.length]),
      speed: new ort.Tensor("float32", new Float32Array([speed]), [1]),
      voice: new ort.Tensor("int64", BigInt64Array.of(BigInt(voice)), [1]),
    });
    parts.push(trim(out.waveform.data));
  }
  const len = parts.reduce((a, p) => a + p.length, 0);
  const all = new Float32Array(len);
  let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
  return all;
}

// Mô hình chèn ~200ms lặng ở hai đầu; cắt còn ~50ms để đọc sát phụ đề hơn.
function trim(w) {
  const cut = Math.floor(SR * 0.15);
  return w.length > cut * 3 ? w.subarray(cut, w.length - cut) : w;
}

async function pump() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length) {
      // Bị tụt lại: chỉ giữ 2 câu mới nhất để không đọc lệch xa phụ đề.
      while (queue.length > 2) queue.shift().done(0);
      const job = queue.shift();
      if (job.gen !== gen) { job.done(0); continue; }
      const e = await loadEngine();
      // Còn câu chờ phía sau hoặc câu trước chưa đọc xong -> đọc nhanh hơn một chút.
      const backlog = queue.length + (ctx && playingUntil > ctx.currentTime + 0.3 ? 1 : 0);
      const speed = Math.min(1.8, job.rate * (1 + 0.2 * backlog));
      // Tách theo dấu câu: đoạn đầu phát ngay khi tổng hợp xong, các đoạn sau nối tiếp.
      let first = true;
      for (const clause of clauses(job.text)) {
        const wav = await synth(e, clause, job.voice, speed, job.enStyle);
        if (job.gen !== gen) break;
        play(wav, job.volume, !first);
        if (first) job.done(Math.max(0, (playingUntil - ctx.currentTime) * 1000)); // báo tab: bắt đầu đọc
        first = false;
      }
      if (first) job.done(0);
      else notifyEnd(job.tabId);
    }
  } catch (err) {
    console.warn("TTS lỗi:", err);
  } finally { busy = false; }
}

function clauses(text) {
  const parts = text.match(/[^,.!?;:，。！？；：、]+[,.!?;:，。！？；：、]*/g) || [text];
  const out = [];
  for (const p of parts) { // gộp đoạn quá ngắn (dưới ~12 ký tự) vào đoạn trước để giọng không bị ngắt vụn
    if (out.length && (out[out.length - 1].length < 12 || p.trim().length < 6)) out[out.length - 1] += " " + p;
    else out.push(p);
  }
  return out.map((p) => p.trim()).filter(Boolean);
}

function play(wav, volume, cont = false) {
  if (!ctx) ctx = new AudioContext({ sampleRate: SR });
  const buf = ctx.createBuffer(1, wav.length, SR);
  buf.copyToChannel(wav, 0);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const g = ctx.createGain(); g.gain.value = volume;
  src.connect(g).connect(ctx.destination);
  const now = ctx.currentTime;
  // Câu cũ còn đọc dở quá 1.2s thì cắt ngang để theo kịp phụ đề mới.
  if (!cont && playingUntil - now > 1.2) { stopSources(); playingUntil = now; }
  const start = Math.max(now, playingUntil);
  src.start(start);
  playingUntil = start + buf.duration;
  live.add(src);
  src.onended = () => live.delete(src);
  asrDuck();
}

// Một câu gồm nhiều đoạn nối tiếp: phải dừng tất cả, không chỉ đoạn xếp cuối.
function stopSources() {
  for (const s of live) { try { s.stop(); } catch {} }
  live.clear();
}

// Báo thời điểm đọc xong cả câu (để tab trả lại âm lượng video đúng lúc)
function notifyEnd(tabId) {
  if (tabId == null) return;
  const ms = Math.max(0, (playingUntil - ctx.currentTime) * 1000);
  chrome.runtime.sendMessage({ type: "ttsEnds", tabId, ms }).catch(() => {});
}

function stopAll() {
  gen++;
  for (const j of queue) j.done(0);
  queue.length = 0;
  stopSources();
  if (ctx) playingUntil = ctx.currentTime;
  asrDuck();
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== "tts") return;
  if (msg.op === "warm") { loadEngine().then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: String(e) })); return true; }
  if (msg.op === "stop") { stopAll(); sendResponse({ ok: true }); return; }
  if (msg.op === "speak" && msg.text) {
    if (msg.interrupt) stopAll();
    queue.push({ text: msg.text, voice: msg.voice | 0, rate: msg.rate || 1, volume: msg.volume ?? 1, enStyle: msg.enStyle || "vi", gen,
      tabId: msg.tabId, done: (ms) => sendResponse({ ok: true, ms }) });
    pump();
    return true; // trả lời khi bắt đầu phát
  }
  sendResponse({ ok: true });
});

// ---------------- Nghe & tạo phụ đề (ASR) ----------------
// Âm thanh tab -> (1) phát lại qua AudioContext thường (vì bắt tab sẽ tắt tiếng tab)
//                 (2) AudioContext 16 kHz + AudioWorklet -> worker SenseVoice.
let asrWorker = null, asrWorkerState = "off", asrProgress = 0; // off | loading | ready
let asr = null; // {tabId, stream, playCtx, capCtx, pass, delayNode, delay, sent, clock, duck, unduckTimer}
let asrDelaySec = 3; // làm trễ tiếng phát lại (giây); 0 = tắt. Nguồn: storage (nếu có), tin nhắn start, hoặc tin "asrDelay" từ tab
const clampDelay = (v) => { v = Number(v); return isFinite(v) ? Math.max(0, Math.min(5, v)) : 3; };
function asrSetDelay(v) {
  asrDelaySec = clampDelay(v);
  const s = asr;
  if (!s) return;
  s.delay = asrDelaySec;
  if (s.delayNode && playCtxOf(s)) s.delayNode.delayTime.setTargetAtTime(asrDelaySec, s.playCtx.currentTime, 0.05);
}
// Offscreen document thường không có chrome.storage; nếu có thì đọc/ nghe trực tiếp.
try {
  if (chrome.storage && chrome.storage.sync) {
    chrome.storage.sync.get({ asrDelay: 3 }, (r) => { asrDelaySec = clampDelay(r.asrDelay); if (asr) asrSetDelay(asrDelaySec); });
    chrome.storage.onChanged.addListener((ch, area) => { if (area === "sync" && ch.asrDelay) asrSetDelay(ch.asrDelay.newValue); });
  }
} catch {}

// Đổi chỉ số mẫu (đã gửi cho worker) thành giờ thật (epoch ms) lúc mẫu đó được nói. Khối âm đến theo thời gian thực.
function asrSampleTime(s, x) {
  const c = s.clock; // [{end, t}] tăng dần
  if (!c.length) return Date.now();
  let lo = 0, hi = c.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (c[m].end >= x) hi = m; else lo = m + 1; }
  const e = c[lo];
  return e.t - (e.end - x) / 16; // 16 mẫu = 1 ms (có thể ngoài đầu/cuối: ngoại suy tuyến tính)
}

function asrNotify(msg) { chrome.runtime.sendMessage(msg).catch(() => {}); }

function asrEnsureWorker() {
  if (asrWorker) return;
  asrWorkerState = "loading"; asrProgress = 0;
  asrWorker = new Worker(chrome.runtime.getURL("asr/asr-worker.js"));
  asrWorker.onmessage = (e) => {
    const m = e.data || {};
    if (m.type === "progress") {
      asrProgress = m.total ? Math.min(100, Math.round((m.loaded / m.total) * 100)) : 0;
      if (asr) asrNotify({ type: "asrState", tabId: asr.tabId, state: "loading", progress: asrProgress });
    } else if (m.type === "ready") {
      asrWorkerState = "ready"; asrProgress = 100;
      if (asr) asrNotify({ type: "asrState", tabId: asr.tabId, state: "ready", progress: 100 });
    } else if (m.type === "text") {
      if (asr) {
        const s = asr, st = m.startSample | 0, en = m.endSample | 0;
        asrNotify({ type: "asrText", tabId: s.tabId, text: m.text || "", lang: m.lang || "", final: !!m.final,
          startSample: st, endSample: en, spokenAt: Math.round(asrSampleTime(s, st)), spokenEndAt: Math.round(asrSampleTime(s, en)),
          dur: Math.max(0, (en - st) / 16000), delay: s.delay });
      }
    } else if (m.type === "error") {
      const tabId = asr && asr.tabId;
      if (asrWorkerState !== "ready") { try { asrWorker.terminate(); } catch {} asrWorker = null; asrWorkerState = "off"; }
      if (tabId != null) { asrNotify({ type: "asrState", tabId, state: "error", error: String(m.error || "Lỗi nhận giọng nói") }); asrStop(false); }
    }
  };
  asrWorker.onerror = (e) => {
    const tabId = asr && asr.tabId;
    try { asrWorker.terminate(); } catch {}
    asrWorker = null; asrWorkerState = "off";
    if (tabId != null) { asrNotify({ type: "asrState", tabId, state: "error", error: "Không chạy được bộ nhận giọng nói: " + (e.message || "") }); asrStop(false); }
  };
  asrWorker.postMessage({ type: "init" });
}

function asrDuck() {
  if (!asr || !asr.pass || !playCtxOf(asr)) return;
  const pc = asr.playCtx, g = asr.pass.gain;
  clearTimeout(asr.unduckTimer);
  const remain = ctx ? Math.max(0, playingUntil - ctx.currentTime) : 0;
  if (remain > 0) {
    g.cancelScheduledValues(pc.currentTime);
    g.setTargetAtTime(Math.max(0, Math.min(1, asr.duck)), pc.currentTime, 0.05);
    asr.unduckTimer = setTimeout(asrDuck, remain * 1000 + 250); // kiểm tra lại khi hết câu
  } else {
    g.cancelScheduledValues(pc.currentTime);
    g.setTargetAtTime(1, pc.currentTime, 0.15);
  }
}
const playCtxOf = (a) => a && a.playCtx && a.playCtx.state !== "closed" ? a.playCtx : null;

async function asrStart(msg) {
  if (asr) await asrStop(true);
  const { tabId, streamId } = msg;
  let stream;
  stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } }, video: false,
  });
  if (typeof msg.delay === "number") asrDelaySec = clampDelay(msg.delay);
  const s = { tabId, stream, playCtx: null, capCtx: null, pass: null, delayNode: null, delay: asrDelaySec, sent: 0, clock: [], duck: typeof msg.duck === "number" ? msg.duck : 0.5, unduckTimer: 0 };
  asr = s;
  try {
    // (1) phát lại âm thanh tab
    s.playCtx = new AudioContext();
    s.pass = s.playCtx.createGain();
    s.delayNode = s.playCtx.createDelay(6);
    s.delayNode.delayTime.value = s.delay;
    s.srcNode = s.playCtx.createMediaStreamSource(stream);
    s.srcNode.connect(s.delayNode).connect(s.pass).connect(s.playCtx.destination);
    // (2) đưa 16 kHz vào worker
    s.capCtx = new AudioContext({ sampleRate: 16000 });
    await s.capCtx.audioWorklet.addModule(chrome.runtime.getURL("asr/asr-capture-worklet.js"));
    const node = new AudioWorkletNode(s.capCtx, "capture-processor", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
    node.port.onmessage = (e) => {
      if (asr === s && asrWorker && asrWorkerState === "ready") {
        const n = e.data.length;
        s.sent += n;
        s.clock.push({ end: s.sent, t: Date.now() }); // khối vừa đến = âm thanh vừa nói xong
        if (s.clock.length > 1200) s.clock.splice(0, 200); // ~2 phút
        asrWorker.postMessage({ type: "audio", samples: e.data }, [e.data.buffer]);
      }
    };
    const mute = s.capCtx.createGain(); mute.gain.value = 0;
    s.capCtx.createMediaStreamSource(stream).connect(node);
    node.connect(mute).connect(s.capCtx.destination);
    stream.getAudioTracks().forEach((t) => t.addEventListener("ended", () => {
      if (asr === s) { asrNotify({ type: "asrState", tabId, state: "off" }); asrStop(false); }
    }));
    asrEnsureWorker();
    asrNotify({ type: "asrState", tabId, state: asrWorkerState, progress: asrProgress });
    if (asrWorkerState === "ready") { s.sent = 0; s.clock = []; asrWorker.postMessage({ type: "reset" }); } // chỉ số mẫu bắt đầu lại từ 0 cùng worker
  } catch (e) {
    await asrStop(false);
    throw e;
  }
}

async function asrStop(notify) {
  const s = asr;
  if (!s) return;
  asr = null;
  clearTimeout(s.unduckTimer);
  try { s.stream.getTracks().forEach((t) => t.stop()); } catch {}
  for (const c of [s.playCtx, s.capCtx]) { try { await c.close(); } catch {} }
  if (asrWorker) asrWorker.postMessage({ type: "reset" });
  if (notify) asrNotify({ type: "asrState", tabId: s.tabId, state: "off" });
}

// Video tạm dừng / tua: giữ hoặc bỏ phần âm đang chờ trong DelayNode để tiếng khớp với hình trễ.
let playOp = Promise.resolve();
function asrPlayback(op) {
  const s = asr, pc = playCtxOf(s);
  if (!s || !pc) return;
  if (op === "flush") { // dựng lại DelayNode: âm cũ bị bỏ, im lặng D giây rồi phát tiếp
    try {
      s.srcNode.disconnect(s.delayNode); s.delayNode.disconnect();
      s.delayNode = pc.createDelay(6);
      s.delayNode.delayTime.value = s.delay;
      s.srcNode.connect(s.delayNode).connect(s.pass);
    } catch (e) { console.warn("flush", e); }
    return;
  }
  playOp = playOp.then(() => (op === "pause" ? pc.suspend() : op === "resume" ? pc.resume() : null)).catch(() => {});
}
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.type !== "asrPlayback") return;
  if (asr && sender && sender.tab && sender.tab.id !== asr.tabId) return;
  asrPlayback(msg.op);
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "asrDelay" && (asr == null || msg.tabId == null || asr.tabId === msg.tabId)) asrSetDelay(msg.delay);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== "asr") return;
  if (msg.op === "start") {
    asrStart(msg).then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }
  if (msg.op === "stop") {
    if (asr && (msg.tabId == null || asr.tabId === msg.tabId)) asrStop(true).then(() => sendResponse({ ok: true }));
    else sendResponse({ ok: true });
    return true;
  }
  if (msg.op === "status") {
    sendResponse({ active: !!asr, tabId: asr ? asr.tabId : null, state: asr ? asrWorkerState : "off", progress: asrProgress });
    return;
  }
});
