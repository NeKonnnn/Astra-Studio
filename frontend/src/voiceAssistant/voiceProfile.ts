import { authFetch, getApiUrl, API_ENDPOINTS } from '../config/api';

export async function fetchVoiceProfile(): Promise<{ exists: boolean; ref_text?: string }> {
  try {
    const r = await authFetch(getApiUrl(API_ENDPOINTS.VOICE_ASSISTANT_VOICE_PROFILE));
    if (!r.ok) return { exists: false };
    const data = (await r.json()) as { exists?: boolean; ref_text?: string };
    return { exists: Boolean(data.exists), ref_text: data.ref_text };
  } catch {
    return { exists: false };
  }
}
