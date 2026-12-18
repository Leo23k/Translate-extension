// AudioWorklet: gom mẫu mono thành khối ~100 ms (Float32) rồi gửi về luồng chính.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = Math.round(sampleRate / 10); // ~100 ms
    this.buf = new Float32Array(this.size);
    this.n = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0];
    if (!ch || !ch.length) return true;
    const L = ch[0], R = ch[1];
    for (let i = 0; i < L.length; i++) {
      this.buf[this.n++] = R ? (L[i] + R[i]) * 0.5 : L[i];
      if (this.n === this.size) {
        this.port.postMessage(this.buf, [this.buf.buffer]);
        this.buf = new Float32Array(this.size);
        this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor("capture-processor", CaptureProcessor);
