/**
 * Отсев ложных расшифровок шума. Whisper и Web Speech часто «слышат»
 * короткие слова на тишине и щелчках — как фильтр в OpenUltron.
 */

const NOISE_PHRASES =
  /^(thank you\.?|thanks\.?|you\.?|bye\.?|the\.?|a\.?|i\.?|uh+\.?|um+\.?|hmm+\.?|mm+\.?|а+\.?|э+\.?|м+\.?|угу\.?|ага\.?|спасибо\.?|продолжение следует\.?|субтитры.*|редактор субтитров.*|\.+)$/i;

export function looksLikeNoiseTranscript(text: string): boolean {
  const said = String(text || '').trim();
  if (said.length < 2) return true;
  if (NOISE_PHRASES.test(said)) return true;
  const words = said.match(/[\p{L}\p{N}']+/gu) ?? [];
  if (!words.length) return true;
  if (words.length === 1 && words[0].length <= 1) return true;
  return false;
}
