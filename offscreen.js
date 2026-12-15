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
