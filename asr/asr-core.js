// Lõi nhận dạng giọng nói: Silero VAD + SenseVoice-Small (CTC) chạy bằng onnxruntime-web.
// Dùng được trong Web Worker (importScripts) và trong Node (để kiểm thử).
/* global ort */
const ASR_SR = 16000;

// ---------- Fbank kiểu Kaldi (giống FunASR WavFrontend) ----------
const FB = (() => {
  const N = 400, SHIFT = 160, NFFT = 512, MELS = 80;
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (N - 1)); // hamming
  const mel = (f) => 1127 * Math.log(1 + f / 700);
  const lo = mel(20), hi = mel(ASR_SR / 2), d = (hi - lo) / (MELS + 1);
  const banks = [];
  for (let m = 0; m < MELS; m++) {
    const l = lo + m * d, c = l + d, r = c + d;
    const w = new Float32Array(NFFT / 2);
    let first = -1, last = -1;
    for (let k = 0; k < NFFT / 2; k++) {
      const x = mel((ASR_SR * k) / NFFT);
      if (x > l && x < r) {
        w[k] = x <= c ? (x - l) / (c - l) : (r - x) / (r - c);
        if (first < 0) first = k; last = k;
      }
    }
    banks.push({ first, w: w.slice(first, last + 1) });
  }
  // FFT thực 512 điểm (radix-2)
  const rev = new Uint32Array(NFFT);
  for (let i = 0; i < NFFT; i++) { let r = 0; for (let b = 0, x = i; b < 9; b++, x >>= 1) r = (r << 1) | (x & 1); rev[i] = r; }
  const cos = new Float32Array(NFFT / 2), sin = new Float32Array(NFFT / 2);
  for (let i = 0; i < NFFT / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / NFFT); sin[i] = -Math.sin((2 * Math.PI * i) / NFFT); }
  const re = new Float32Array(NFFT), im = new Float32Array(NFFT), frame = new Float32Array(N);
  function fft() {
    for (let i = 0; i < NFFT; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= NFFT; size <<= 1) {
      const half = size >> 1, step = NFFT / size;
      for (let s = 0; s < NFFT; s += size) for (let k = 0; k < half; k++) {
        const wr = cos[k * step], wi = sin[k * step], a = s + k, b = a + half;
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
  // samples: Float32 [-1,1] 16 kHz -> Float32Array(T*80)
  return function fbank(samples) {
    const T = samples.length < N ? 0 : 1 + Math.floor((samples.length - N) / SHIFT);
    const out = new Float32Array(T * MELS);
    for (let t = 0; t < T; t++) {
      let mean = 0;
      for (let i = 0; i < N; i++) { frame[i] = samples[t * SHIFT + i] * 32768; mean += frame[i]; }
      mean /= N;
      for (let i = 0; i < N; i++) frame[i] -= mean;
      for (let i = N - 1; i > 0; i--) frame[i] -= 0.97 * frame[i - 1];
      frame[0] -= 0.97 * frame[0];
      re.fill(0); im.fill(0);
      for (let i = 0; i < N; i++) re[i] = frame[i] * win[i];
      fft();
      for (let m = 0; m < MELS; m++) {
        const { first, w } = banks[m];
        let e = 0;
        for (let k = 0; k < w.length; k++) { const q = first + k; e += w[k] * (re[q] * re[q] + im[q] * im[q]); }
        out[t * MELS + m] = Math.log(Math.max(e, 1.1920929e-7));
      }
    }
    return { feats: out, T };
  };
})();

class SenseVoice {
  constructor(session, meta, tokens) {
    this.s = session;
    this.negMean = Float32Array.from(meta.neg_mean.split(",").map(Number));
    this.invStd = Float32Array.from(meta.inv_stddev.split(",").map(Number));
    this.lfrM = +meta.lfr_window_size; this.lfrN = +meta.lfr_window_shift;
    this.withItn = +meta.with_itn;
    this.tokens = tokens;
  }
  async recognize(samples) {
    const { feats, T } = FB(samples);
    if (T < 10) return null;
    const m = this.lfrM, n = this.lfrN, D = 80 * m, pad = (m - 1) >> 1;
    const L = Math.ceil(T / n);
    const x = new Float32Array(L * D);
    for (let i = 0; i < L; i++) for (let j = 0; j < m; j++) {
      const src = Math.min(T - 1, Math.max(0, i * n + j - pad));
      x.set(feats.subarray(src * 80, src * 80 + 80), i * D + j * 80);
    }
    for (let i = 0; i < x.length; i++) { const k = i % D; x[i] = (x[i] + this.negMean[k]) * this.invStd[k]; }
    const out = await this.s.run({
      x: new ort.Tensor("float32", x, [1, L, D]),
      x_length: new ort.Tensor("int32", Int32Array.of(L), [1]),
      language: new ort.Tensor("int32", Int32Array.of(0), [1]),
      text_norm: new ort.Tensor("int32", Int32Array.of(this.withItn), [1]),
    });
    const lg = out.logits, [, F, V] = lg.dims, data = lg.data;
    const ids = [];
    for (let f = 0; f < F; f++) {
      let best = 0, bv = -Infinity;
      for (let v = 0, o = f * V; v < V; v++) if (data[o + v] > bv) { bv = data[o + v]; best = v; }
      ids.push(best);
    }
    const lang = (this.tokens[ids[0]] || "").replace(/[<|>]/g, "");
    let text = "", prev = -1;
    for (let f = 4; f < ids.length; f++) { // 4 vị trí đầu: ngôn ngữ, cảm xúc, sự kiện, ITN
      const id = ids[f];
      if (id !== prev && id !== 0) text += this.tokens[id] || "";
      prev = id;
    }
    text = text.replace(/<\|[^|]*\|>/g, "").replace(/▁/g, " ").replace(/\s+/g, " ").trim();
    return { text, lang };
  }
}

// ---------- Silero VAD v4 (cửa sổ 512 mẫu = 32 ms) ----------
class Vad {
  constructor(session) { this.s = session; this.reset(); }
  reset() { this.h = new Float32Array(128); this.c = new Float32Array(128); }
  async prob(win512) {
    const r = await this.s.run({
      x: new ort.Tensor("float32", win512, [1, 512]),
      h: new ort.Tensor("float32", this.h, [2, 1, 64]),
      c: new ort.Tensor("float32", this.c, [2, 1, 64]),
    });
    this.h = r.new_h.data; this.c = r.new_c.data;
    return r.prob.data[0];
  }
}

// ---------- Cắt câu theo VAD ----------
// onText({text, lang, final:true}) chỉ được gọi với câu đã chốt (không gửi bản tạm để phụ đề không nhảy chữ).
// Khi người nói nói liền không nghỉ: nhận thử mỗi ~0.9s; câu nào đã kết thúc bằng dấu câu và giống nhau ở
// 2 lần nhận liên tiếp thì chốt sớm câu đó, không đợi hết đoạn.
class Segmenter {
  constructor(vad, asr, onText, opt = {}) {
    this.vad = vad; this.asr = asr; this.onText = onText;
    this.endSilenceMs = opt.endSilenceMs ?? 250;   // im lặng bao lâu thì chốt câu
    this.maxSegMs = opt.maxSegMs ?? 5000;          // câu dài quá thì cắt để không trễ
    this.partialMs = opt.partialMs ?? 900;         // nhận tạm mỗi ~0.9s khi đang nói
    this.pending = new Float32Array(0);
    this.pre = [];          // đệm 0.3s trước khi bắt đầu nói
    this.seg = []; this.segLen = 0;
    this.inSpeech = false; this.silence = 0; this.sincePartial = 0;
    this.busy = Promise.resolve();
    this.pos = 0;           // chỉ số mẫu (16 kHz) của cửa sổ đang xử lý, tính từ lúc tạo Segmenter
    this.skip = 0;          // số mẫu đã bị bỏ ngoài Segmenter (hàng đợi quá tải) -> cộng vào chỉ số tuyệt đối
    this.segStart = 0;      // chỉ số mẫu bắt đầu câu hiện tại
    this.commitAt = 0;      // chỉ số mẫu (xấp xỉ) tới đó đã chốt sớm
  }
  addSkip(n) { this.skip += n; }
  push(samples) { // Float32 16 kHz
    const a = new Float32Array(this.pending.length + samples.length);
    a.set(this.pending); a.set(samples, this.pending.length);
    let o = 0;
    const jobs = [];
    while (a.length - o >= 512) { jobs.push(a.slice(o, o + 512)); o += 512; }
    this.pending = a.slice(o);
    this.busy = this.busy.then(async () => { for (const w of jobs) await this.step(w); }).catch((e) => console.warn(e));
    return this.busy;
  }
  concat() {
    const out = new Float32Array(this.segLen); let o = 0;
    for (const s of this.seg) { out.set(s, o); o += s.length; }
    return out;
  }
  async step(w) {
    const winStart = this.pos + this.skip;
    this.pos += 512;
    const winEnd = winStart + 512;
    const p = await this.vad.prob(w);
    const ms = 32;
    if (!this.inSpeech) {
      this.pre.push(w); if (this.pre.length > 10) this.pre.shift();
      if (p > 0.5) {
        this.inSpeech = true; this.silence = 0; this.sincePartial = 0;
        this.segStart = this.commitAt = winEnd - this.pre.length * 512; // pre đã gồm cửa sổ hiện tại
        this.seg = [...this.pre]; this.segLen = this.seg.length * 512; this.pre = [];
        this.committed = ""; this.lastPartial = "";
      }
      return;
    }
    this.seg.push(w); this.segLen += 512; this.sincePartial += ms;
    this.silence = p < 0.35 ? this.silence + ms : 0;
    const dur = (this.segLen / ASR_SR) * 1000;
    if (this.silence >= this.endSilenceMs || dur >= this.maxSegMs) {
      const audio = this.concat();
      this.inSpeech = false; this.seg = []; this.segLen = 0;
      const r = await this.asr.recognize(audio);
      const rest = r && r.text ? this.after(r.text) : "";
      const endSample = Math.max(this.commitAt, winEnd - Math.min(this.silence, this.endSilenceMs) * 16); // bỏ đoạn im lặng cuối
      this.onText({ text: rest, lang: r ? r.lang : "", final: true, startSample: this.commitAt, endSample });
    } else if (this.sincePartial >= this.partialMs && dur > 600) {
      this.sincePartial = 0;
      const r = await this.asr.recognize(this.concat());
      if (!r || !r.text) return;
      const stable = stablePrefix(this.lastPartial, r.text, this.committed);
      this.lastPartial = r.text;
      if (stable.length > this.committed.length) {
        const text = this.after(stable);
        this.committed = stable;
        if (text) {
          // thời điểm nói xong phần đã chốt: ước theo tỉ lệ ký tự trên phần đã nhận (từ đầu câu tới hiện tại)
          const k = (t) => Array.from(t).filter((c) => /[\p{L}\p{N}]/u.test(c)).length;
          const frac = Math.min(1, k(stable) / Math.max(1, k(r.text)));
          const endSample = Math.max(this.commitAt, Math.round(this.segStart + frac * (winEnd - this.segStart)));
          this.onText({ text, lang: r.lang, final: true, startSample: this.commitAt, endSample });
          this.commitAt = endSample;
        }
      }
    }
  }
  // Phần chữ chưa chốt: bỏ đoạn đầu đã gửi (so theo ký tự chữ/số, bỏ qua dấu câu và khoảng trắng).
  after(text) {
    if (!this.committed) return text.trim();
    const key = (c) => /[\p{L}\p{N}]/u.test(c);
    const need = Array.from(this.committed).filter(key).length;
    let seen = 0, i = 0;
    const chars = Array.from(text);
    for (; i < chars.length && seen < need; i++) if (key(chars[i])) seen++;
    while (i < chars.length && !key(chars[i])) i++;
    return chars.slice(i).join("").trim();
  }
}

// Phần đầu giống nhau của 2 lần nhận, cắt tới chỗ ngắt gần cuối nhất: dấu kết câu, hoặc dấu phẩy/chấm phẩy
// nếu đoạn mới (kể từ chỗ đã chốt) đủ dài (>= 8 chữ) -> các dòng phụ đề ngắn, ngắt theo nhịp người nói.
function stablePrefix(a, b, committed = "") {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  const key = (c) => /[\p{L}\p{N}]/u.test(c);
  const done = Array.from(committed).filter(key).length;
  const ca = Array.from(a.slice(0, n));
  let best = "", letters = 0, pos = 0;
  for (let i = 0; i < ca.length; i++) {
    const c = ca[i]; pos += c.length;
    if (key(c)) { letters++; continue; }
    const strong = "。！？.!?".includes(c), weak = "，,；;".includes(c);
    if (!strong && !weak) continue;
    const cjk = "。！？，；".includes(c);
    const nx = ca[i + 1];
    if (!cjk && nx !== undefined && !/\s/.test(nx)) continue; // "2.5", "1,000": không phải dấu ngắt
    if (weak && letters - done < 8) continue;
    if (letters <= done) continue;
    best = a.slice(0, pos);
  }
  if (!best) return "";
  // chỉ chốt khi dấu ngắt đó cũng có mặt ở bản mới
  return b.startsWith(best) ? best : "";
}

function parseTokens(txt) {
  const t = [];
  for (const line of txt.split("\n")) {
    const i = line.lastIndexOf(" ");
    if (i > 0) t[+line.slice(i + 1)] = line.slice(0, i);
  }
  return t;
}

if (typeof module !== "undefined") module.exports = { FB, SenseVoice, Vad, Segmenter, parseTokens };
