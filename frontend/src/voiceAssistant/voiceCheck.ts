/**
 * «Это голос владельца?» — POST сырого 16-bit PCM.
 * Сломанная проверка пропускает реплику: помощник не должен оглохнуть.
 */

import { authFetch, getApiUrl, API_ENDPOINTS } from '../config/api';

export type VoiceVerdict = { owner: boolean; short: boolean; enrolled: boolean };

const PASS: VoiceVerdict = { owner: true, short: false, enrolled: false };
const CHECK_TIMEOUT_MS = 2000;

export async function fetchVoiceIdStatus(): Promise<{
  enrolled: boolean;
  model_ready: boolean;
  lines: string[];
}> {
  try {
    const r = await authFetch(getApiUrl(API_ENDPOINTS.VOICE_ASSISTANT_VOICE_ID));
    if (!r.ok) return { enrolled: false, model_ready: false, lines: [] };
    const d = (await r.json()) as { enrolled?: boolean; model_ready?: boolean; lines?: string[] };
    return {
      enrolled: Boolean(d.enrolled),
      model_ready: Boolean(d.model_ready),
      lines: Array.isArray(d.lines) ? d.lines : [],
    };
  } catch {
    return { enrolled: false, model_ready: false, lines: [] };
  }
}

export async function checkOwnerPcm(pcm: Int16Array, rate: number): Promise<VoiceVerdict> {
  try {
    const copy = new Int16Array(pcm.length);
    copy.set(pcm);
    const r = await authFetch(
      `${getApiUrl(API_ENDPOINTS.VOICE_ASSISTANT_VOICE_ID_CHECK)}?rate=${rate}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: copy.buffer,
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      },
    );
    if (!r.ok) return PASS;
    const d = (await r.json()) as {
      owner?: boolean;
      too_short?: boolean;
      enrolled?: boolean;
    };
    return {
      owner: d.owner !== false,
      short: d.too_short === true,
      enrolled: Boolean(d.enrolled),
    };
  } catch {
    return PASS;
  }
}
