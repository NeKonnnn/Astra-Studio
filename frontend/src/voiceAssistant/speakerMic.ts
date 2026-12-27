/**
 * Параллельный захват микрофона: шумовой порог + кольцевой буфер PCM.
 * Web Speech сам открывает микрофон, поэтому держим свой поток с NS/EC,
 * чтобы отсекать тишину/шум и проверять голос владельца.
 */

import { MIC_GET_USER_MEDIA } from './micConstraints';
import { floatTo16kPcm } from './pcmWav';

const RING_SECONDS = 20;
const SPEECH_HOLD_MS = 1800;

export class SpeakerMicGate {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private tap: ScriptProcessorNode | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  private ring: Float32Array | null = null;
  private pos = 0;
  private rate = 48000;
  private noise = 0.01;
  private lastSpeechAt = 0;
  private running = false;

  get active(): boolean {
    return this.running;
  }

  async start(): Promise<boolean> {
    if (this.running) return true;
    if (!navigator.mediaDevices?.getUserMedia) return false;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia(MIC_GET_USER_MEDIA);
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctx();
      await this.ctx.resume().catch(() => undefined);
      this.rate = this.ctx.sampleRate;
      this.ring = new Float32Array(Math.floor(this.rate * RING_SECONDS));
      this.pos = 0;
      this.src = this.ctx.createMediaStreamSource(this.stream);
      this.tap = this.ctx.createScriptProcessor(4096, 1, 1);
      const mute = this.ctx.createGain();
      mute.gain.value = 0;
      this.tap.onaudioprocess = (event) => {
        const input = event.inputBuffer.getChannelData(0);
        this.push(input);
      };
      this.src.connect(this.tap);
      this.tap.connect(mute);
      mute.connect(this.ctx.destination);
      this.running = true;
      this.noise = 0.01;
      this.lastSpeechAt = 0;
      return true;
    } catch {
      this.stop();
      return false;
    }
  }

  stop(): void {
    this.running = false;
    try {
      this.tap?.disconnect();
      this.src?.disconnect();
    } catch {
      /* ignore */
    }
    this.tap = null;
    this.src = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
    this.ring = null;
  }

  /** Недавняя громкость выше адаптивного шумового пола. */
  hadRecentSpeech(holdMs = SPEECH_HOLD_MS): boolean {
    if (!this.running) return true;
    return Date.now() - this.lastSpeechAt <= holdMs;
  }

  recentPcm16(seconds = 4): { pcm: Int16Array; rate: number } {
    if (!this.ring || !this.running) return { pcm: new Int16Array(0), rate: 16000 };
    const take = Math.min(this.ring.length, Math.floor(this.rate * seconds));
    const out = new Float32Array(take);
    const start = this.pos - take;
    for (let i = 0; i < take; i += 1) {
      const idx = ((start + i) % this.ring.length + this.ring.length) % this.ring.length;
      out[i] = this.ring[idx];
    }
    return { pcm: floatTo16kPcm(out, this.rate, 16000), rate: 16000 };
  }

  private push(input: Float32Array): void {
    if (!this.ring) return;
    let sum = 0;
    for (let i = 0; i < input.length; i += 1) {
      const v = input[i];
      this.ring[this.pos % this.ring.length] = v;
      this.pos += 1;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / Math.max(1, input.length));
    const loud = rms > Math.max(this.noise * 3, 0.012);
    if (loud) {
      this.lastSpeechAt = Date.now();
    } else {
      this.noise = this.noise * 0.98 + rms * 0.02;
    }
  }
}
