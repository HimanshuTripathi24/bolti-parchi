// Hold-to-talk voice recorder for doctors. Records the microphone as 16 kHz mono WAV, which the
// Gemini reader accepts everywhere (unlike browser-specific formats such as WebM).
// The audio stays in the page until the doctor's recording is sent to be read; it is never stored.

const RATE = 16000;
export const MAX_SECONDS = 90; // keeps the upload under the 4.5 MB request limit

export class Recorder {
  constructor({ onLevel, onTick, onMax } = {}) {
    this.onLevel = onLevel;
    this.onTick = onTick;
    this.onMax = onMax;
  }

  /** Asks for the microphone (once) and starts recording. */
  async start() {
    this.cancelled = false;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    // Stopped while the microphone was still starting: switch it straight off and record nothing.
    if (this.cancelled) {
      stream.getTracks().forEach((t) => t.stop());
      return false;
    }
    this.stream = stream;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new Ctx();
    this.source = this.ctx.createMediaStreamSource(this.stream);
    // ScriptProcessor is old but works in every browser and needs no extra script file.
    this.node = this.ctx.createScriptProcessor(4096, 1, 1);
    this.chunks = [];
    this.length = 0;
    this.started = performance.now();
    this.node.onaudioprocess = (e) => {
      const input = e.inputBuffer.getChannelData(0);
      this.chunks.push(new Float32Array(input));
      this.length += input.length;
      let peak = 0;
      for (let i = 0; i < input.length; i += 32) peak = Math.max(peak, Math.abs(input[i]));
      this.onLevel?.(Math.min(1, peak * 1.6));
      const secs = this.seconds();
      this.onTick?.(secs);
      if (secs >= MAX_SECONDS) this.onMax?.();
    };
    this.source.connect(this.node);
    this.node.connect(this.ctx.destination);
    return true;
  }

  seconds() {
    return this.ctx ? this.length / this.ctx.sampleRate : 0;
  }

  /** Stops and returns { blob, seconds } as 16 kHz mono WAV. */
  async stop() {
    if (!this.ctx) {
      this.cancelled = true; // start() will see this and not begin
      return null;
    }
    this.node.disconnect();
    this.source.disconnect();
    this.stream.getTracks().forEach((t) => t.stop());
    const inRate = this.ctx.sampleRate;
    await this.ctx.close();
    this.ctx = null;
    const all = new Float32Array(this.length);
    let o = 0;
    for (const c of this.chunks) { all.set(c, o); o += c.length; }
    this.chunks = [];
    const pcm = downsample(all, inRate, RATE);
    return { blob: new Blob([wav(pcm, RATE)], { type: "audio/wav" }), seconds: pcm.length / RATE };
  }

  /** Stops without keeping anything. */
  async cancel() {
    try { await this.stop(); } catch {}
  }
}

/** Averages samples down to the target rate (simple low-pass for speech). */
function downsample(input, from, to) {
  if (from === to) return input;
  const ratio = from / to;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio), end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    out[i] = sum / Math.max(1, end - start);
  }
  return out;
}

function wav(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}

/** Blob -> base64 (without the data: prefix). */
export function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1]);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}
