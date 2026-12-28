import catalog from './commandCatalog.json';
import { normalizeSpeechText } from './wakeWord';
import type { VoiceIntent, VoiceIntentId, VoiceIntentParams } from './types';

type CatalogPhrase = { text: string; params?: VoiceIntentParams };
type CatalogIntent = {
  id: VoiceIntentId;
  confirmPhrase: string;
  strict?: boolean;
  phrases?: CatalogPhrase[];
  slots?: CatalogPhrase[];
};

type CommandCatalog = {
  fillers: string[];
  commandHints: string[];
  intents: CatalogIntent[];
};

const COMMAND_CATALOG = catalog as CommandCatalog;
const FILLERS = new Set(COMMAND_CATALOG.fillers);
const INLINE_FILLERS = new Set(['пожалуйста', 'прошу']);
const SLOT_RE = /\{([a-zA-Z]+)\}/;

export function stripCommandFillers(raw: string): string {
  const words = normalizeSpeechText(raw)
    .split(' ')
    .filter((word) => word && !INLINE_FILLERS.has(word));
  while (words.length && FILLERS.has(words[0])) words.shift();
  while (words.length && FILLERS.has(words[words.length - 1])) words.pop();
  return words.join(' ');
}

export function catalogCommandHints(): string[] {
  return COMMAND_CATALOG.commandHints;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur.push(Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost));
    }
    prev = cur;
  }
  return prev[b.length];
}

function maxDistance(length: number): number {
  if (length < 8) return 0;
  if (length < 18) return 1;
  return 2;
}

function closeEnough(said: string, phrase: string): number | null {
  const distance = levenshtein(said, phrase);
  const limit = maxDistance(Math.max(said.length, phrase.length));
  if (distance > limit) return null;
  if (distance / Math.max(said.length, phrase.length, 1) > 0.2) return null;
  return distance;
}

function hit(
  intent: CatalogIntent,
  params: VoiceIntentParams,
  rawText: string,
  confidence: number,
): VoiceIntent {
  return {
    id: intent.id,
    params,
    confidence,
    confirmPhrase: intent.confirmPhrase,
    rawText,
  };
}

function matchExact(text: string): VoiceIntent | null {
  for (const intent of COMMAND_CATALOG.intents) {
    for (const phrase of intent.phrases || []) {
      if (normalizeSpeechText(phrase.text) === text) {
        return hit(intent, { ...(phrase.params || {}) }, text, 0.96);
      }
    }
  }
  return null;
}

function splitSlot(template: string): { prefix: string; slot: string } | null {
  const match = SLOT_RE.exec(template);
  if (!match || match.index == null) return null;
  return {
    prefix: normalizeSpeechText(template.slice(0, match.index)),
    slot: match[1],
  };
}

function matchSlots(text: string, fuzzy: boolean): VoiceIntent | null {
  let best: { intent: CatalogIntent; params: VoiceIntentParams; distance: number } | null = null;
  let tie = false;
  for (const intent of COMMAND_CATALOG.intents) {
    for (const phrase of intent.slots || []) {
      const parsed = splitSlot(phrase.text);
      if (!parsed || !parsed.prefix) continue;
      let distance = 0;
      let rest = '';
      if (text === parsed.prefix) continue;
      if (text.startsWith(`${parsed.prefix} `)) {
        rest = text.slice(parsed.prefix.length).trim();
      } else if (fuzzy && !intent.strict) {
        const window = text.split(' ').slice(0, parsed.prefix.split(' ').length).join(' ');
        const scored = closeEnough(window, parsed.prefix);
        if (scored == null) continue;
        distance = scored;
        rest = text.slice(window.length).trim();
      } else {
        continue;
      }
      if (!rest) continue;
      const params = { ...(phrase.params || {}), [parsed.slot]: rest } as VoiceIntentParams;
      if (!best || distance < best.distance) {
        best = { intent, params, distance };
        tie = false;
      } else if (best && distance === best.distance && best.intent.id !== intent.id) {
        tie = true;
      }
    }
  }
  if (!best || tie) return null;
  return hit(best.intent, best.params, text, fuzzy ? 0.84 : 0.93);
}

function matchFuzzy(text: string): VoiceIntent | null {
  let best: { intent: CatalogIntent; phrase: CatalogPhrase; distance: number } | null = null;
  let tie = false;
  for (const intent of COMMAND_CATALOG.intents) {
    if (intent.strict) continue;
    for (const phrase of intent.phrases || []) {
      const normalized = normalizeSpeechText(phrase.text);
      const distance = closeEnough(text, normalized);
      if (distance == null || distance === 0) continue;
      if (!best || distance < best.distance) {
        best = { intent, phrase, distance };
        tie = false;
      } else if (best && distance === best.distance && best.intent.id !== intent.id) {
        tie = true;
      }
    }
  }
  if (!best || tie) return null;
  return hit(best.intent, { ...(best.phrase.params || {}) }, text, 0.8);
}

export function matchCatalogIntent(rawText: string): VoiceIntent | null {
  const text = stripCommandFillers(rawText);
  if (!text) return null;
  return matchExact(text) || matchSlots(text, false) || matchFuzzy(text) || matchSlots(text, true);
}

export function catalogConfirmPhrases(): Partial<Record<VoiceIntentId, string>> {
  return Object.fromEntries(COMMAND_CATALOG.intents.map((intent) => [intent.id, intent.confirmPhrase]));
}
