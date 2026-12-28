/**
 * Streaming TTS: озвучка по фразам + barge-in.
 * Пока идёт TTS — микрофон глушится (иначе echo → мгновенный stop и «тишина»).
 */

import { authFetch, getApiUrl, API_ENDPOINTS } from '../config/api';
import { loadVoiceAssistantSettings } from './settings';
import { vaLog, vaWarn } from './log';
import type { VoiceAssistantTtsEngine } from './types';

export type TtsVoiceOpts = {
  voice_id?: string;
  voice_speaker?: string;
  speech_rate?: number;
  engine?: VoiceAssistantTtsEngine;
  sileroAvailable?: boolean;
};

type QueueItem = { text: string; resolve: () => void };

let speaking = false;
let aborted = false;
let currentAudio: HTMLAudioElement | null = null;
let queue: QueueItem[] = [];
let pumping = false;
let micMutedUntil = 0;
const audioCache = new Map<string, string>();
const inflightClips = new Map<string, Promise<string | null>>();
let audioUnlocked = false;
let playbackCtx: AudioContext | null = null;
let playhead = 0;
const liveSources = new Set<AudioBufferSourceNode>();
const liveFinishes = new Set<() => void>();

type MicMuteListener = (muted: boolean) => void;
const micMuteListeners = new Set<MicMuteListener>();

export function onMicMuteChange(cb: MicMuteListener): () => void {
  micMuteListeners.add(cb);
  return () => micMuteListeners.delete(cb);
}

function setMicMuted(ms: number): void {
  micMutedUntil = Math.max(micMutedUntil, Date.now() + ms);
  micMuteListeners.forEach((cb) => cb(true));
}

export function isMicMutedForTts(): boolean {
  return Date.now() < micMutedUntil || speaking || pumping;
}

export function isLiveTtsSpeaking(): boolean {
  return speaking || pumping || queue.length > 0;
}

/** Разблокировка autoplay после жеста пользователя (вкл. VA). */
export async function unlockAudioPlayback(): Promise<void> {
  if (audioUnlocked || typeof window === 'undefined') return;
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctx) {
      const ctx = new Ctx();
      if (ctx.state === 'suspended') await ctx.resume();
      const buf = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
      await ctx.close();
    }
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(' ');
      u.volume = 0;
      window.speechSynthesis.speak(u);
      window.speechSynthesis.cancel();
    }
    audioUnlocked = true;
    vaLog('audio_unlocked');
  } catch (e) {
    vaWarn('audio_unlock_fail', { error: e instanceof Error ? e.message : String(e) });
  }
}

export function bargeInStopAll(): void {
  aborted = true;
  queue = [];
  pumping = false;
  speaking = false;
  inflightClips.clear();
  stopScheduledPlayback();
  if (currentAudio) {
    currentAudio.pause();
    currentAudio.src = '';
    currentAudio = null;
  }
  if (typeof window !== 'undefined' && window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
  // Короткий mute после стопа, чтобы не поймать хвост эха
  setMicMuted(500);
  vaLog('barge_in_stop');
}

export function resetTtsAbortFlag(): void {
  aborted = false;
}

export function pullSentences(buffer: string): { sentences: string[]; rest: string } {
  const sentences: string[] = [];
  let rest = buffer;
  const re = /([^.!?\n]+[.!?…]+)(\s+|$)|([^\n]+)\n+/g;
  let lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rest)) !== null) {
    const piece = (m[1] || m[3] || '').trim();
    if (piece) sentences.push(piece);
    lastIndex = m.index + m[0].length;
  }
  rest = rest.slice(lastIndex);
  // Незакрытый хвост держим до точки или конца ответа.
  // Разрез посреди фразы запускал отдельный клип и давал слышимую паузу.
  return { sentences, rest };
}

function stopScheduledPlayback(): void {
  liveSources.forEach((src) => {
    try {
      src.stop();
    } catch {
      /* already stopped */
    }
    try {
      src.disconnect();
    } catch {
      /* noop */
    }
  });
  liveSources.clear();
  liveFinishes.forEach((finish) => finish());
  liveFinishes.clear();
  playhead = 0;
}

function playbackContext(): AudioContext {
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!playbackCtx || playbackCtx.state === 'closed') {
    playbackCtx = new Ctx();
    playhead = 0;
  }
  return playbackCtx;
}

/** Срезает тишину по краям клипа, оставляя короткий запас, чтобы стык не щёлкал. */
export function trimClipSilence(ctx: AudioContext, buffer: AudioBuffer): AudioBuffer {
  const data = buffer.getChannelData(0);
  const threshold = 0.012;
  let start = 0;
  let end = data.length - 1;
  while (start < data.length && Math.abs(data[start]) < threshold) start += 1;
  while (end > start && Math.abs(data[end]) < threshold) end -= 1;
  const pad = Math.floor(buffer.sampleRate * 0.012);
  start = Math.max(0, start - pad);
  end = Math.min(data.length - 1, end + pad);
  const length = Math.max(1, end - start + 1);
  if (start === 0 && length === data.length) return buffer;
  const out = ctx.createBuffer(buffer.numberOfChannels, length, buffer.sampleRate);
  for (let ch = 0; ch < buffer.numberOfChannels; ch += 1) {
    out.copyToChannel(buffer.getChannelData(ch).subarray(start, start + length), ch);
  }
  return out;
}

type ClipHandle = { ended: Promise<void> };

/** Ставит клип на общую шкалу. `ended` нельзя возвращать голым Promise: await его разворачивает. */
async function scheduleClip(url: string): Promise<ClipHandle> {
  const ctx = playbackContext();
  if (ctx.state === 'suspended') await ctx.resume();
  const raw = await (await fetch(url)).arrayBuffer();
  const decoded = await ctx.decodeAudioData(raw.slice(0));
  if (aborted) return { ended: Promise.resolve() };
  const buffer = trimClipSilence(ctx, decoded);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.connect(ctx.destination);
  const startAt = Math.max(ctx.currentTime + 0.02, playhead);
  src.start(startAt);
  playhead = startAt + buffer.duration;
  liveSources.add(src);
  speaking = true;
  const ended = new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      liveSources.delete(src);
      liveFinishes.delete(finish);
      resolve();
    };
    liveFinishes.add(finish);
    src.onended = finish;
  });
  return { ended };
}

function resolveEngine(opts?: TtsVoiceOpts): 'silero' | 'browser' | 'omnivoice' {
  const settings = loadVoiceAssistantSettings();
  const pref = opts?.engine || settings.ttsEngine || 'auto';
  if (pref === 'browser') return 'browser';
  if (pref === 'omnivoice') return 'omnivoice';
  if (pref === 'silero') return 'silero';
  if (opts?.sileroAvailable === false) return 'browser';
  if (pref === 'auto') return 'browser';
  return 'silero';
}

function optsRate(v: number): number {
  return Math.min(2, Math.max(0.5, v || 1.05));
}

function pickRussianVoice(): SpeechSynthesisVoice | null {
  if (!window.speechSynthesis) return null;
  const voices = window.speechSynthesis.getVoices();
  return (
    voices.find((v) => /ru(-|_)?RU/i.test(v.lang) && /google/i.test(v.name)) ||
    voices.find((v) => /^ru/i.test(v.lang)) ||
    null
  );
}

async function speakBrowser(text: string): Promise<void> {
  if (aborted || !text.trim()) return;
  if (!window.speechSynthesis) {
    vaWarn('tts_no_speech_synthesis');
    return;
  }
  // Chrome: voices могут подгрузиться асинхронно
  if (window.speechSynthesis.getVoices().length === 0) {
    await new Promise<void>((resolve) => {
      const done = () => {
        window.speechSynthesis.onvoiceschanged = null;
        resolve();
      };
      window.speechSynthesis.onvoiceschanged = done;
      setTimeout(done, 300);
    });
  }

  setMicMuted(Math.max(1500, text.length * 60));
  await new Promise<void>((resolve) => {
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'ru-RU';
    const voice = pickRussianVoice();
    if (voice) utter.voice = voice;
    const settings = loadVoiceAssistantSettings();
    utter.rate = optsRate(settings.speechRate);
    utter.volume = 1;
    speaking = true;
    vaLog('tts_browser_speak', { text: text.slice(0, 120), voice: voice?.name || null });
    utter.onend = () => {
      speaking = false;
      setMicMuted(400);
      resolve();
    };
    utter.onerror = (ev) => {
      speaking = false;
      vaWarn('tts_browser_error', { error: String((ev as SpeechSynthesisErrorEvent).error || 'error') });
      resolve();
    };
    if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
      window.speechSynthesis.cancel();
    }
    window.speechSynthesis.speak(utter);
  });
}

async function fetchOmnivoiceUrl(text: string): Promise<string | null> {
  const form = new FormData();
  form.append('text', text);
  const resp = await authFetch(getApiUrl(API_ENDPOINTS.VOICE_ASSISTANT_OMNIVOICE_SYNTH), {
    method: 'POST',
    body: form,
  });
  if (!resp.ok) {
    vaWarn('tts_omnivoice_fail', { status: resp.status });
    return null;
  }
  const blob = await resp.blob();
  if (!blob.size) return null;
  return URL.createObjectURL(blob);
}

function sileroCacheKey(text: string, opts?: TtsVoiceOpts): string {
  const settings = loadVoiceAssistantSettings();
  const voice_speaker = opts?.voice_speaker || settings.voiceSpeaker || 'baya';
  const speech_rate = optsRate(opts?.speech_rate ?? settings.speechRate);
  return `${voice_speaker}|${speech_rate}|${text}`;
}

async function fetchSileroUrl(text: string, opts?: TtsVoiceOpts): Promise<string | null> {
  const settings = loadVoiceAssistantSettings();
  const voice_id = opts?.voice_id || settings.voiceId || 'ru';
  const voice_speaker = opts?.voice_speaker || settings.voiceSpeaker || 'baya';
  const speech_rate = optsRate(opts?.speech_rate ?? settings.speechRate);
  const cacheKey = sileroCacheKey(text, opts);
  const cached = audioCache.get(cacheKey);
  if (cached) return cached;
  const resp = await authFetch(getApiUrl(API_ENDPOINTS.VOICE_SYNTHESIZE), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice_id, voice_speaker, speech_rate }),
  });
  if (!resp.ok) {
    vaWarn('tts_silero_fail', { status: resp.status });
    return null;
  }
  const blob = await resp.blob();
  if (!blob.size) return null;
  const url = URL.createObjectURL(blob);
  if (audioCache.size > 40) {
    const first = audioCache.keys().next().value;
    if (first) {
      URL.revokeObjectURL(audioCache.get(first)!);
      audioCache.delete(first);
    }
  }
  audioCache.set(cacheKey, url);
  return url;
}

async function takeClip(key: string, loader: () => Promise<string | null>): Promise<string | null> {
  const pending = inflightClips.get(key);
  if (pending) {
    inflightClips.delete(key);
    return pending;
  }
  return loader();
}

function prefetchNextClip(opts?: TtsVoiceOpts): void {
  if (aborted || !queue.length) return;
  const engine = resolveEngine(opts);
  if (engine === 'browser') return;
  const next = queue[0]?.text;
  if (!next) return;
  const key = engine === 'omnivoice' ? `o:${next}` : `s:${sileroCacheKey(next, opts)}`;
  if (inflightClips.has(key)) return;
  const loader =
    engine === 'omnivoice' ? () => fetchOmnivoiceUrl(next) : () => fetchSileroUrl(next, opts);
  const pending = loader().catch((e) => {
    vaWarn('tts_prefetch_fail', { error: e instanceof Error ? e.message : String(e) });
    return null;
  });
  inflightClips.set(key, pending);
}

async function scheduleSpokenClip(
  text: string,
  engine: 'silero' | 'omnivoice',
  opts?: TtsVoiceOpts,
): Promise<ClipHandle> {
  if (engine === 'omnivoice') {
    const url = await takeClip(`o:${text}`, () => fetchOmnivoiceUrl(text));
    if (!url) {
      await speakBrowser(text);
      return { ended: Promise.resolve() };
    }
    setMicMuted(Math.max(2000, text.length * 70));
    vaLog('tts_omnivoice_play', { text: text.slice(0, 120) });
    try {
      const clip = await scheduleClip(url);
      URL.revokeObjectURL(url);
      return clip;
    } catch (e) {
      URL.revokeObjectURL(url);
      vaWarn('tts_omnivoice_play_fail', { error: e instanceof Error ? e.message : String(e) });
      await speakBrowser(text);
      return { ended: Promise.resolve() };
    }
  }
  const cacheKey = sileroCacheKey(text, opts);
  let url = audioCache.get(cacheKey) || null;
  if (!url) url = await takeClip(`s:${cacheKey}`, () => fetchSileroUrl(text, opts));
  if (!url) {
    await speakBrowser(text);
    return { ended: Promise.resolve() };
  }
  if (aborted) return { ended: Promise.resolve() };
  setMicMuted(Math.max(2000, text.length * 70));
  vaLog('tts_silero_play', { text: text.slice(0, 120) });
  try {
    return await scheduleClip(url);
  } catch (e) {
    vaWarn('tts_silero_play_fail', { error: e instanceof Error ? e.message : String(e) });
    await speakBrowser(text);
    return { ended: Promise.resolve() };
  }
}

async function pump(opts?: TtsVoiceOpts): Promise<void> {
  if (pumping) return;
  pumping = true;
  const engine = resolveEngine(opts);
  const endings: Promise<void>[] = [];
  try {
    while (!aborted) {
      while (queue.length && !aborted) {
        const item = queue.shift()!;
        vaLog('tts_chunk', { engine, text: item.text.slice(0, 120) });
        prefetchNextClip(opts);
        if (engine === 'browser') {
          await speakBrowser(item.text);
          item.resolve();
          continue;
        }
        try {
          // Следующий клип синтезируем и ставим на шкалу, пока играет текущий.
          const clip = await scheduleSpokenClip(item.text, engine, opts);
          endings.push(
            clip.ended.then(() => {
              setMicMuted(400);
              item.resolve();
            }),
          );
        } catch (e) {
          vaWarn('tts_chunk_fail', { error: e instanceof Error ? e.message : String(e) });
          await speakBrowser(item.text);
          item.resolve();
        }
      }
      if (!endings.length) break;
      await Promise.all(endings.splice(0));
    }
    for (const item of queue.splice(0)) item.resolve();
  } finally {
    pumping = false;
    speaking = false;
    micMuteListeners.forEach((cb) => cb(isMicMutedForTts()));
  }
}

export function enqueueSpeak(text: string, opts?: TtsVoiceOpts): Promise<void> {
  const phrase = String(text || '').trim();
  if (!phrase || aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    queue.push({ text: phrase, resolve });
    void pump(opts);
  });
}

export async function speakNow(text: string, opts?: TtsVoiceOpts): Promise<void> {
  queue = [];
  stopScheduledPlayback();
  if (currentAudio) {
    currentAudio.pause();
    currentAudio.src = '';
    currentAudio = null;
  }
  if (typeof window !== 'undefined' && window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
  speaking = false;
  pumping = false;
  aborted = false;
  await enqueueSpeak(text, opts);
  await flushTtsQueue();
}

export async function flushTtsQueue(): Promise<void> {
  while ((pumping || queue.length > 0) && !aborted) {
    await new Promise((r) => setTimeout(r, 40));
  }
}
