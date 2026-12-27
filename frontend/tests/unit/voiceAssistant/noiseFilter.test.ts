import { looksLikeNoiseTranscript } from '@/voiceAssistant/noiseFilter';
import { encodeWavPcm16, floatTo16kPcm } from '@/voiceAssistant/pcmWav';

describe('looksLikeNoiseTranscript', () => {
  it('rejects empty and filler hallucinations', () => {
    expect(looksLikeNoiseTranscript('')).toBe(true);
    expect(looksLikeNoiseTranscript('.')).toBe(true);
    expect(looksLikeNoiseTranscript('thank you')).toBe(true);
    expect(looksLikeNoiseTranscript('Спасибо.')).toBe(true);
    expect(looksLikeNoiseTranscript('Продолжение следует')).toBe(true);
    expect(looksLikeNoiseTranscript('угу')).toBe(true);
  });

  it('keeps real commands', () => {
    expect(looksLikeNoiseTranscript('астра создай чат')).toBe(false);
    expect(looksLikeNoiseTranscript('какая погода')).toBe(false);
  });
});

describe('pcm helpers', () => {
  it('resamples and writes a wav header', () => {
    const src = new Float32Array(48000);
    src[100] = 0.5;
    const pcm = floatTo16kPcm(src, 48000, 16000);
    expect(pcm.length).toBe(16000);
    const wav = encodeWavPcm16(pcm, 16000);
    expect(wav.type).toBe('audio/wav');
    expect(wav.size).toBe(44 + 16000 * 2);
  });
});
