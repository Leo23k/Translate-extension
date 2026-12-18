// Worker nhận dạng giọng nói (SenseVoice-Small + Silero VAD) chạy trên onnxruntime-web (WASM, 1 luồng).
/* global ort, importScripts, Vad, SenseVoice, Segmenter, parseTokens */
importScripts('../tts/ort.wasm.min.js', 'asr-core.js');
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.wasm.wasmPaths = new URL('../tts/', self.location).href;

const MODEL_URL = self.__ASR_MODEL_URL ||
  'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx';
const CACHE_NAME = 'pt-asr-v1';
const MAX_QUEUE = 16000 * 3; // quá 3 giây chưa xử lý thì bỏ phần cũ nhất

let seg = null, vad = null, ready = false, initPromise = null;
let gen = 0, svRef = null;
let queue = [], queued = 0, draining = false, dropped = 0; // dropped: mẫu bỏ vì quá tải, để chỉ số mẫu vẫn khớp thời gian thật

async function getModelBytes() {
  let cache = null;
  try { cache = await caches.open(CACHE_NAME); } catch (e) { /* không có Cache Storage */ }
  if (cache) {
    const hit = await cache.match(MODEL_URL);
    if (hit) return new Uint8Array(await hit.arrayBuffer());
  }
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error('Tải model lỗi HTTP ' + res.status);
  const total = +res.headers.get('content-length') || 0;
  const reader = res.body.getReader();
  const chunks = []; let loaded = 0, lastPct = -1;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); loaded += value.length;
    const pct = total ? Math.floor((loaded / total) * 50) : Math.floor(loaded / 2e6);
    if (pct !== lastPct) { lastPct = pct; self.postMessage({ type: 'progress', loaded, total }); }
  }
  const bytes = new Uint8Array(loaded);
  let o = 0; for (const c of chunks) { bytes.set(c, o); o += c.length; }
  if (total && loaded !== total) throw new Error('Tải model chưa đủ dữ liệu');
  self.postMessage({ type: 'progress', loaded, total: total || loaded });
  if (cache) {
    try {
      await cache.put(MODEL_URL, new Response(bytes, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(loaded) } }));
    } catch (e) { /* hết dung lượng: vẫn dùng được lần này */ }
  }
  return bytes;
}

async function fetchRel(name, kind) {
  const r = await fetch(new URL(name, self.location).href);
  if (!r.ok) throw new Error('Không tải được ' + name);
  return kind === 'text' ? r.text() : kind === 'json' ? r.json() : new Uint8Array(await r.arrayBuffer());
}

async function init() {
  const opt = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
  const [bytes, tokTxt, meta, vadBytes] = await Promise.all([
    getModelBytes(), fetchRel('tokens.txt', 'text'), fetchRel('sensevoice-meta.json', 'json'), fetchRel('silero_vad.onnx', 'bin'),
  ]);
  const asrSession = await ort.InferenceSession.create(bytes, opt);
  const vadSession = await ort.InferenceSession.create(vadBytes, opt);
  vad = new Vad(vadSession);
  const sv = new SenseVoice(asrSession, meta, parseTokens(tokTxt));
  svRef = sv; seg = makeSeg(null);
  ready = true;
}

function makeSeg(prevBusy) {
  const myGen = gen;
  const s = new Segmenter(vad, svRef, (r) => {
    if (myGen === gen) self.postMessage({ type: 'text', text: r.text || '', lang: r.lang || '', final: !!r.final, startSample: r.startSample | 0, endSample: r.endSample | 0 });
  });
  // đợi việc dở của Segmenter cũ xong rồi mới xoá trạng thái VAD
  s.busy = (prevBusy || Promise.resolve()).then(() => vad.reset());
  return s;
}

async function drain() {
  if (draining) return;
  draining = true;
  try {
    while (queue.length) {
      const s = queue.shift(); queued -= s.length;
      if (dropped) { seg.addSkip(dropped); dropped = 0; }
      await seg.push(s);
    }
  } catch (e) { /* bỏ qua lỗi từng đoạn */ }
  draining = false;
}

self.onmessage = (ev) => {
  const m = ev.data || {};
  if (m.type === 'init') {
    if (!initPromise) {
      initPromise = init().then(() => self.postMessage({ type: 'ready' }), (e) => {
        initPromise = null; // cho phép thử lại
        self.postMessage({ type: 'error', error: String((e && e.message) || e) });
      });
    } else if (ready) self.postMessage({ type: 'ready' });
  } else if (m.type === 'audio') {
    if (!ready || !m.samples) return;
    queue.push(m.samples); queued += m.samples.length;
    while (queued > MAX_QUEUE && queue.length > 1) { const d = queue.shift().length; queued -= d; dropped += d; }
    drain();
  } else if (m.type === 'reset') {
    queue = []; queued = 0; dropped = 0;
    if (ready) { gen++; seg = makeSeg(seg.busy); }
  }
};
