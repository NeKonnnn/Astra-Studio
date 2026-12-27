import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  FormControl,
  FormControlLabel,
  InputLabel,
  MenuItem,
  Select,
  Slider,
  Switch,
  TextField,
  Typography,
  Chip,
} from '@mui/material';
import RecordVoiceOverIcon from '@mui/icons-material/RecordVoiceOver';
import MicIcon from '@mui/icons-material/Mic';
import {
  isWebSpeechAvailable,
  loadVoiceAssistantSettings,
  updateVoiceAssistantSettings,
  VOICE_ASSISTANT_SETTINGS_CHANGED,
  SILERO_VOICE_OPTIONS,
  type VoiceAssistantSettings,
  type TtsStatusResponse,
  type VoiceAssistantTtsEngine,
} from '../../voiceAssistant';
import { fetchVaTtsStatus } from '../../voiceAssistant/ttsStatus';
import { speakConfirmation } from '../../voiceAssistant/ttsConfirm';
import { MIC_GET_USER_MEDIA } from '../../voiceAssistant/micConstraints';
import { blobToWav16k } from '../../voiceAssistant/pcmWav';
import { fetchVoiceIdStatus } from '../../voiceAssistant/voiceCheck';
import { VOICE_ASSISTANT_VOICE_ID_CHANGED } from '../../voiceAssistant/types';
import { authFetch, getApiUrl, API_ENDPOINTS } from '../../config/api';
import { useAppActions } from '../../contexts/AppContext';
import { useHotkeyBindings } from '../../hooks/useHotkeyBindings';

export default function VoiceAssistantSettings() {
  const { bindings, format } = useHotkeyBindings();
  const [settings, setSettings] = useState<VoiceAssistantSettings>(() =>
    loadVoiceAssistantSettings(),
  );
  const [ttsStatus, setTtsStatus] = useState<TtsStatusResponse | null>(null);
  const [testing, setTesting] = useState(false);
  const [recording, setRecording] = useState(false);
  const [profileExists, setProfileExists] = useState(false);
  const [refText, setRefText] = useState('');
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const [voiceEnrolled, setVoiceEnrolled] = useState(false);
  const [voiceLines, setVoiceLines] = useState<string[]>([]);
  const [voiceClips, setVoiceClips] = useState<Array<Blob | null>>([null, null, null]);
  const [voiceRecIdx, setVoiceRecIdx] = useState<number | null>(null);
  const [voiceSaving, setVoiceSaving] = useState(false);
  const voiceRecRef = useRef<MediaRecorder | null>(null);
  const voiceChunksRef = useRef<BlobPart[]>([]);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const { showNotification } = useAppActions();
  const webSpeech = isWebSpeechAvailable();

  const refreshTts = async () => {
    const st = await fetchVaTtsStatus(true);
    setTtsStatus(st);
  };

  const refreshVoiceId = async () => {
    const st = await fetchVoiceIdStatus();
    setVoiceEnrolled(st.enrolled);
    if (st.lines.length) setVoiceLines(st.lines);
  };

  const refreshProfile = async () => {
    try {
      const r = await authFetch(getApiUrl(API_ENDPOINTS.VOICE_ASSISTANT_VOICE_PROFILE));
      if (!r.ok) {
        setProfileExists(false);
        return;
      }
      const data = (await r.json()) as { exists?: boolean; ref_text?: string };
      setProfileExists(Boolean(data.exists));
      if (data.ref_text) setRefText(data.ref_text);
    } catch {
      setProfileExists(false);
    }
  };

  useEffect(() => {
    const onChange = () => setSettings(loadVoiceAssistantSettings());
    window.addEventListener(VOICE_ASSISTANT_SETTINGS_CHANGED, onChange);
    void refreshTts();
    void refreshProfile();
    void refreshVoiceId();
    return () => window.removeEventListener(VOICE_ASSISTANT_SETTINGS_CHANGED, onChange);
  }, []);

  const patch = (partial: Partial<VoiceAssistantSettings>) => {
    const next = updateVoiceAssistantSettings(partial);
    setSettings(next);
  };

  const onTestVoice = async () => {
    setTesting(true);
    try {
      await speakConfirmation('Привет! Я голосовой помощник Астра. Проверка голоса.', {
        voice_id: settings.voiceId,
        voice_speaker: settings.voiceSpeaker,
        speech_rate: settings.speechRate,
        sileroAvailable: ttsStatus?.available !== false,
      });
    } finally {
      setTesting(false);
    }
  };

  const sileroOk = ttsStatus?.available === true;
  const sileroBlocked = ttsStatus?.blocked === true;

  return (
    <Box sx={{ p: 3 }}>
      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Typography variant="h6" gutterBottom sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <RecordVoiceOverIcon color="primary" />
            Голосовой помощник
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            После «{settings.wakeWord || 'астра'}» — команда или вопрос. Быстрый вызов:{' '}
            <strong>{format(bindings.activateVoiceAssistant)}</strong> (меняется в «Сочетание
            клавиш»). Ответ стримится и озвучивается по фразам; можно перебить речь (barge-in).
          </Typography>

          {!webSpeech && (
            <Alert severity="warning" sx={{ mb: 2 }}>
              Web Speech API недоступен. Будет WhisperX (медленнее). Рекомендуется Chrome.
            </Alert>
          )}

          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2, flexWrap: 'wrap' }}>
            <Typography variant="body2" fontWeight={600}>
              Silero TTS:
            </Typography>
            {ttsStatus == null ? (
              <Chip size="small" label="проверка…" />
            ) : sileroOk ? (
              <Chip size="small" color="success" label={`доступен (${ttsStatus.status})`} />
            ) : (
              <Chip size="small" color="warning" label={`недоступен / blocked (${ttsStatus.status})`} />
            )}
            <Button size="small" onClick={() => void refreshTts()}>
              Обновить
            </Button>
          </Box>
          {sileroBlocked && (
            <Alert severity="info" sx={{ mb: 2 }}>
              {ttsStatus?.hint ||
                'Silero недоступен. Озвучка пойдёт через голос браузера (speechSynthesis), пока сервис не поднимется.'}
              {ttsStatus?.error ? ` (${ttsStatus.error})` : ''}
            </Alert>
          )}

          <FormControlLabel
            control={
              <Switch
                checked={settings.enabled}
                onChange={(_, checked) => patch({ enabled: checked })}
                color="primary"
              />
            }
            label="Включить голосовой помощник"
          />

          <FormControlLabel
            sx={{ display: 'block', mt: 1 }}
            control={
              <Switch
                checked={settings.confirmTts}
                onChange={(_, checked) => patch({ confirmTts: checked })}
                color="primary"
              />
            }
            label="Голосовое подтверждение / ответы (TTS)"
          />

          <TextField
            fullWidth
            size="small"
            label="Wake-word"
            value={settings.wakeWord}
            onChange={(e) => patch({ wakeWord: e.target.value })}
            sx={{ mt: 2, maxWidth: 360 }}
            helperText="Фраза активации, например «астра»"
          />

          <TextField
            fullWidth
            size="small"
            label="Язык распознавания"
            value={settings.language}
            onChange={(e) => patch({ language: e.target.value })}
            sx={{ mt: 2, maxWidth: 360 }}
            helperText="BCP-47, по умолчанию ru-RU"
          />
        </CardContent>
      </Card>

      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Typography variant="subtitle1" gutterBottom>
            Слушать только мой голос
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            Запишите три фразы обычным голосом. После этого помощник откликается на вас и
            пропускает шум, телевизор, чужие голоса и эхо озвучки. Пока слепка нет, слышен любой голос.
          </Typography>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2, flexWrap: 'wrap' }}>
            <Chip
              size="small"
              color={voiceEnrolled ? 'success' : 'default'}
              label={voiceEnrolled ? 'Голос записан' : 'Голос не записан'}
            />
          </Box>
          {(voiceLines.length ? voiceLines : [
            'Астра, какая сегодня погода и какие у меня встречи?',
            'Астра, открой новый чат и найди вчерашнее обсуждение.',
            'Астра, поставь таймер на десять минут и напомни размяться.',
          ]).map((line, i) => (
            <Box key={line} sx={{ mb: 1.5 }}>
              <Typography variant="body2" sx={{ mb: 0.5 }}>
                {i + 1}. {line}
              </Typography>
              <Button
                size="small"
                variant={voiceRecIdx === i ? 'contained' : 'outlined'}
                color={voiceRecIdx === i ? 'error' : 'primary'}
                startIcon={<MicIcon />}
                disabled={voiceRecIdx !== null && voiceRecIdx !== i}
                onClick={() => {
                  if (voiceRecIdx === i) {
                    voiceRecRef.current?.stop();
                    return;
                  }
                  void (async () => {
                    try {
                      const stream = await navigator.mediaDevices.getUserMedia(MIC_GET_USER_MEDIA);
                      voiceStreamRef.current = stream;
                      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
                        ? 'audio/webm;codecs=opus'
                        : 'audio/webm';
                      const rec = new MediaRecorder(stream, { mimeType: mime });
                      voiceChunksRef.current = [];
                      const t0 = Date.now();
                      rec.ondataavailable = (e) => {
                        if (e.data.size) voiceChunksRef.current.push(e.data);
                      };
                      rec.onstop = () => {
                        stream.getTracks().forEach((t) => t.stop());
                        voiceStreamRef.current = null;
                        const secs = (Date.now() - t0) / 1000;
                        setVoiceRecIdx(null);
                        if (secs < 1.5) {
                          showNotification('warning', 'Слишком коротко. Прочитайте фразу целиком.');
                          return;
                        }
                        const blob = new Blob(voiceChunksRef.current, { type: mime });
                        setVoiceClips((prev) => prev.map((c, j) => (j === i ? blob : c)));
                      };
                      voiceRecRef.current = rec;
                      rec.start();
                      setVoiceRecIdx(i);
                      window.setTimeout(() => {
                        if (voiceRecRef.current?.state === 'recording') voiceRecRef.current.stop();
                      }, 8000);
                    } catch {
                      showNotification('error', 'Нет доступа к микрофону');
                    }
                  })();
                }}
              >
                {voiceRecIdx === i ? 'Стоп' : voiceClips[i] ? 'Перезаписать' : 'Записать'}
              </Button>
              {voiceClips[i] && (
                <Chip size="small" sx={{ ml: 1 }} color="success" label="есть запись" />
              )}
            </Box>
          ))}
          <Button
            variant="contained"
            sx={{ mr: 1 }}
            disabled={voiceSaving || voiceClips.some((c) => !c) || voiceRecIdx !== null}
            onClick={() => {
              void (async () => {
                setVoiceSaving(true);
                try {
                  const form = new FormData();
                  for (let i = 0; i < voiceClips.length; i += 1) {
                    const clip = voiceClips[i];
                    if (!clip) return;
                    const wav = await blobToWav16k(clip);
                    form.append('files', wav, `clip${i}.wav`);
                  }
                  const resp = await authFetch(getApiUrl(API_ENDPOINTS.VOICE_ASSISTANT_VOICE_ID), {
                    method: 'POST',
                    body: form,
                  });
                  if (!resp.ok) {
                    const err = await resp.json().catch(() => ({}));
                    showNotification(
                      'error',
                      (err as { detail?: string }).detail || 'Не удалось сохранить голос',
                    );
                    return;
                  }
                  setVoiceEnrolled(true);
                  setVoiceClips([null, null, null]);
                  window.dispatchEvent(new Event(VOICE_ASSISTANT_VOICE_ID_CHANGED));
                  showNotification('success', 'Голос сохранён. Помощник слушает только вас.');
                } catch {
                  showNotification('error', 'Не удалось обработать запись');
                } finally {
                  setVoiceSaving(false);
                }
              })();
            }}
          >
            {voiceSaving ? 'Сохраняю…' : 'Сохранить мой голос'}
          </Button>
          <Button
            variant="text"
            color="inherit"
            disabled={!voiceEnrolled}
            onClick={() => {
              void (async () => {
                await authFetch(getApiUrl(API_ENDPOINTS.VOICE_ASSISTANT_VOICE_ID), {
                  method: 'DELETE',
                });
                setVoiceEnrolled(false);
                window.dispatchEvent(new Event(VOICE_ASSISTANT_VOICE_ID_CHANGED));
                showNotification('info', 'Слепок голоса удалён. Снова слышен любой голос.');
              })();
            }}
          >
            Забыть мой голос
          </Button>
        </CardContent>
      </Card>

      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Typography variant="subtitle1" gutterBottom>
            Голос озвучки
          </Typography>

          <FormControl size="small" sx={{ mt: 1, minWidth: 220, mr: 2 }}>
            <InputLabel id="va-voice-label">Голос Silero</InputLabel>
            <Select
              labelId="va-voice-label"
              label="Голос Silero"
              value={settings.voiceSpeaker}
              onChange={(e) => patch({ voiceSpeaker: String(e.target.value) })}
            >
              {SILERO_VOICE_OPTIONS.map((v) => (
                <MenuItem key={v.id} value={v.id}>
                  {v.label}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          <FormControl size="small" sx={{ mt: 1, minWidth: 220 }}>
            <InputLabel id="va-engine-label">Движок TTS</InputLabel>
            <Select
              labelId="va-engine-label"
              label="Движок TTS"
              value={settings.ttsEngine}
              onChange={(e) => patch({ ttsEngine: e.target.value as VoiceAssistantTtsEngine })}
            >
              <MenuItem value="auto">Авто (браузер — быстрее)</MenuItem>
              <MenuItem value="browser">Только браузер</MenuItem>
              <MenuItem value="silero">Только Silero</MenuItem>
              <MenuItem value="omnivoice">Мой голос (OmniVoice)</MenuItem>
            </Select>
          </FormControl>

          <Box sx={{ mt: 2, maxWidth: 360 }}>
            <Typography variant="body2" gutterBottom>
              Скорость речи: {settings.speechRate.toFixed(2)}
            </Typography>
            <Slider
              min={0.5}
              max={1.8}
              step={0.05}
              value={settings.speechRate}
              onChange={(_, v) => patch({ speechRate: v as number })}
              valueLabelDisplay="auto"
            />
          </Box>

          <Button
            variant="outlined"
            sx={{ mt: 2, mr: 1 }}
            disabled={testing}
            onClick={() => void onTestVoice()}
          >
            {testing ? 'Озвучиваю…' : 'Проверить голос'}
          </Button>
        </CardContent>
      </Card>

      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Typography variant="subtitle1" gutterBottom>
            Мой голос (OmniVoice)
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            Запишите 3–10 секунд своей речи. Модель клонирует голос для озвучки VA.
            Веса модели — CC-BY-NC (некоммерческое использование). Записывайте только свой голос.
          </Typography>

          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1, flexWrap: 'wrap' }}>
            <Chip
              size="small"
              color={
                ttsStatus?.omnivoice?.ready
                  ? 'success'
                  : ttsStatus?.omnivoice?.available
                    ? 'warning'
                    : 'default'
              }
              label={
                ttsStatus?.omnivoice?.ready
                  ? 'OmniVoice готов'
                  : ttsStatus?.omnivoice?.available
                    ? `OmniVoice: ${ttsStatus.omnivoice.status}`
                    : ttsStatus?.omnivoice?.status === 'unhealthy'
                      ? 'OmniVoice ошибка загрузки'
                      : 'OmniVoice выкл / недоступен'
              }
            />
            <Chip
              size="small"
              color={profileExists ? 'success' : 'default'}
              label={profileExists ? 'Образец записан' : 'Образец не записан'}
            />
          </Box>
          {(ttsStatus?.omnivoice?.hint || ttsStatus?.omnivoice?.error) && (
            <Alert
              severity={ttsStatus?.omnivoice?.available ? 'info' : 'warning'}
              sx={{ mb: 1 }}
            >
              {ttsStatus?.omnivoice?.hint || ttsStatus?.omnivoice?.error}
            </Alert>
          )}

          <TextField
            fullWidth
            size="small"
            label="Текст образца (необязательно)"
            value={refText}
            onChange={(e) => setRefText(e.target.value)}
            sx={{ mb: 1, maxWidth: 480 }}
            helperText="Что вы произнесёте при записи — повышает качество клона"
          />

          <Button
            variant={recording ? 'contained' : 'outlined'}
            color={recording ? 'error' : 'primary'}
            startIcon={<MicIcon />}
            sx={{ mr: 1 }}
            onClick={() => {
              if (recording) {
                mediaRecorderRef.current?.stop();
                setRecording(false);
                return;
              }
              void (async () => {
                try {
                  const stream = await navigator.mediaDevices.getUserMedia(MIC_GET_USER_MEDIA);
                  const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
                    ? 'audio/webm;codecs=opus'
                    : 'audio/webm';
                  const rec = new MediaRecorder(stream, { mimeType: mime });
                  chunksRef.current = [];
                  rec.ondataavailable = (e) => {
                    if (e.data.size) chunksRef.current.push(e.data);
                  };
                  rec.onstop = async () => {
                    stream.getTracks().forEach((t) => t.stop());
                    const blob = new Blob(chunksRef.current, { type: mime });
                    const form = new FormData();
                    form.append('file', blob, 'ref.webm');
                    if (refText.trim()) form.append('ref_text', refText.trim());
                    const resp = await authFetch(
                      getApiUrl(API_ENDPOINTS.VOICE_ASSISTANT_VOICE_PROFILE),
                      { method: 'POST', body: form },
                    );
                    if (!resp.ok) {
                      showNotification('error', 'Не удалось сохранить образец голоса');
                      return;
                    }
                    setProfileExists(true);
                    patch({ ttsEngine: 'omnivoice' });
                    showNotification('success', 'Голос сохранён. Движок TTS: OmniVoice');
                  };
                  mediaRecorderRef.current = rec;
                  rec.start();
                  setRecording(true);
                  // авто-стоп ~7с
                  window.setTimeout(() => {
                    if (mediaRecorderRef.current?.state === 'recording') {
                      mediaRecorderRef.current.stop();
                      setRecording(false);
                    }
                  }, 7000);
                  showNotification('info', 'Говорите 3–7 секунд…');
                } catch {
                  showNotification('error', 'Нет доступа к микрофону');
                }
              })();
            }}
          >
            {recording ? 'Стоп' : 'Записать мой голос (~7с)'}
          </Button>
          <Button
            variant="text"
            color="inherit"
            disabled={!profileExists}
            onClick={() => {
              void (async () => {
                await authFetch(getApiUrl(API_ENDPOINTS.VOICE_ASSISTANT_VOICE_PROFILE), {
                  method: 'DELETE',
                });
                setProfileExists(false);
                if (settings.ttsEngine === 'omnivoice') patch({ ttsEngine: 'auto' });
                showNotification('info', 'Образец голоса удалён');
              })();
            }}
          >
            Удалить образец
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <Typography variant="subtitle1" gutterBottom>
            Примеры
          </Typography>
          <Typography variant="body2" color="text.secondary" component="div">
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              <li>«Астра, создай чат»</li>
              <li>«Астра, какая погода?» — live-ответ с озвучкой</li>
              <li>Во время ответа можно перебить речь — генерация остановится</li>
              <li>«Астра, выключи помощника»</li>
            </ul>
          </Typography>
        </CardContent>
      </Card>
    </Box>
  );
}
