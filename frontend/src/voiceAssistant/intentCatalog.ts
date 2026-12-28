import { catalogConfirmPhrases } from './commandMatch';
import type { VoiceIntentId } from './types';

export const INTENT_CONFIRM: Partial<Record<VoiceIntentId, string>> = catalogConfirmPhrases();
