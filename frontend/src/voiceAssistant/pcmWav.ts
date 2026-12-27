/** 16-bit WAV и PCM для записи слепка голоса и проверки владельца. */

export function floatTo16kPcm(input: Float32Array, fromRate: number, toRate = 16000): Int16Array {
  if (!input.length) return new Int16Array(0);
  const ratio = fromRate / toRate;
  const n = Math.max(1, Math.round(input.length / ratio));
  const out = new Int16Array(n);
  for (let i = 0; i < n; i += 1) {
    const src = Math.min(input.length - 1, i * ratio);
    const i0 = Math.floor(src);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const frac = src - i0;
    const sample = input[i0] * (1 - frac) + input[i1] * frac;
    const clipped = Math.max(-1, Math.min(1, sample));
    out[i] = clipped < 0 ? clipped * 0x8000 : clipped * 0x7fff;
  }
  return out;
}

export function encodeWavPcm16(pcm: Int16Array, sampleRate: number): Blob {
  const bytes = pcm.length * 2;
  const buf = new ArrayBuffer(44 + bytes);
  const view = new DataView(buf);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + bytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, bytes, true);
  for (let i = 0; i < pcm.length; i += 1) view.setInt16(44 + i * 2, pcm[i], true);
  return new Blob([buf], { type: 'audio/wav' });
}

export async function blobTo16kPcm(blob: Blob): Promise<Int16Array> {
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx();
  try {
    const audio = await ctx.decodeAudioData(await blob.arrayBuffer());
    const channel = audio.getChannelData(0);
    return floatTo16kPcm(channel, audio.sampleRate, 16000);
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

export async function blobToWav16k(blob: Blob): Promise<Blob> {
  const pcm = await blobTo16kPcm(blob);
  return encodeWavPcm16(pcm, 16000);
}
