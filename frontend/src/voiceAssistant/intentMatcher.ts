import { matchCatalogIntent } from './commandMatch';
import type { VoiceIntent } from './types';

export function matchLocalIntent(rawText: string): VoiceIntent | null {
  return matchCatalogIntent(rawText);
}
