import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTheme } from '@mui/material/styles';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Divider,
  FormControlLabel,
  IconButton,
  List,
  ListItem,
  ListItemText,
  Popover,
  Slider,
  Switch,
  TextField,
  Tooltip,
  Typography,
  Chip,
} from '@mui/material';
import RecordVoiceOverIcon from '@mui/icons-material/RecordVoiceOver';
import MicIcon from '@mui/icons-material/Mic';
import HelpOutlineIcon from '@mui/icons-material/HelpOutline';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import {
  isWebSpeechAvailable,
  loadVoiceAssistantSettings,
  updateVoiceAssistantSettings,
  VOICE_ASSISTANT_SETTINGS_CHANGED,
  SILERO_VOICE_OPTIONS,
  VOICE_ASSISTANT_LANGUAGE_OPTIONS,
  VOICE_ASSISTANT_TTS_ENGINE_OPTIONS,
  type VoiceAssistantSettings as VoiceAssistantSettingsState,
  type TtsStatusResponse,
} from '../../voiceAssistant';
import { fetchVaTtsStatus } from '../../voiceAssistant/ttsStatus';
import { speakConfirmation } from '../../voiceAssistant/ttsConfirm';
import { MIC_GET_USER_MEDIA } from '../../voiceAssistant/micConstraints';
import { blobToWav16k } from '../../voiceAssistant/pcmWav';
import { fetchVoiceIdStatus } from '../../voiceAssistant/voiceCheck';
import { fetchVoiceProfile } from '../../voiceAssistant/voiceProfile';
import { VOICE_ASSISTANT_VOICE_ID_CHANGED } from '../../voiceAssistant/types';
import { authFetch, getApiUrl, API_ENDPOINTS } from '../../config/api';
import { useAppActions } from '../../contexts/AppContext';
import { useHotkeyBindings } from '../../hooks/useHotkeyBindings';
import {
  getDropdownPopoverPaperSx,
  getDropdownItemSx,
  getDropdownTriggerButtonSx,
  getDropdownTriggerTextSx,
  getDropdownChevronSx,
  getDropdownItemStateSx,
  getFormFieldInputSx,
} from '../../constants/menuStyles';
import {
  MODEL_SETTINGS_LABEL_WRAPPER_SX,
  MODEL_SETTINGS_HELP_ICON_BUTTON_SX,
} from '../../constants/modelSettingsStyles';

function HelpLabel({
  text,
  help,
  ariaLabel,
}: {
  text: string;
  help: string;
  ariaLabel: string;
}) {
  return (
    <Box sx={MODEL_SETTINGS_LABEL_WRAPPER_SX} component="span">
      {text}
      <Tooltip title={help} arrow>
        <IconButton
          size="small"
          sx={MODEL_SETTINGS_HELP_ICON_BUTTON_SX}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          aria-label={ariaLabel}
        >
          <HelpOutlineIcon fontSize="small" color="action" />
        </IconButton>
      </Tooltip>
    </Box>
  );
}

export default function VoiceAssistantSettings({
  isDarkMode: isDarkModeProp,
}: {
  isDarkMode?: boolean;
} = {}) {
  const theme = useTheme();
  const isDarkMode = isDarkModeProp ?? theme.palette.mode === 'dark';
  const dropdownItemSx = useMemo(() => getDropdownItemSx(isDarkMode), [isDarkMode]);
  const dropdownTriggerSx = useMemo(() => getDropdownTriggerButtonSx(isDarkMode), [isDarkMode]);
  const dropdownTriggerTextSx = useMemo(() => getDropdownTriggerTextSx(isDarkMode), [isDarkMode]);
  const dropdownChevronSx = useMemo(() => getDropdownChevronSx(isDarkMode), [isDarkMode]);
  const fieldSx = useMemo(() => getFormFieldInputSx(isDarkMode), [isDarkMode]);

  const { bindings, format } = useHotkeyBindings();
  const [settings, setSettings] = useState<VoiceAssistantSettingsState>(() =>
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

  const [languagePopoverAnchor, setLanguagePopoverAnchor] = useState<HTMLElement | null>(null);
  const [voicePopoverAnchor, setVoicePopoverAnchor] = useState<HTMLElement | null>(null);
  const [enginePopoverAnchor, setEnginePopoverAnchor] = useState<HTMLElement | null>(null);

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
    const data = await fetchVoiceProfile();
    setProfileExists(data.exists);
    if (data.ref_text) setRefText(data.ref_text);
  };

  useEffect(() => {
    const onChange = () => setSettings(loadVoiceAssistantSettings());
    window.addEventListener(VOICE_ASSISTANT_SETTINGS_CHANGED, onChange);
    void refreshTts();
    void refreshProfile();
    void refreshVoiceId();
    return () => window.removeEventListener(VOICE_ASSISTANT_SETTINGS_CHANGED, onChange);
  }, []);

  const patch = (partial: Partial<VoiceAssistantSettingsState>) => {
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

  const languageOptions = useMemo(() => {
    if (VOICE_ASSISTANT_LANGUAGE_OPTIONS.some((o) => o.id === settings.language)) {
      return VOICE_ASSISTANT_LANGUAGE_OPTIONS;
    }
    return [...VOICE_ASSISTANT_LANGUAGE_OPTIONS, { id: settings.language, label: settings.language }];
  }, [settings.language]);

  const languageLabel =
    languageOptions.find((o) => o.id === settings.language)?.label || settings.language;
  const voiceLabel =
    SILERO_VOICE_OPTIONS.find((o) => o.id === settings.voiceSpeaker)?.label || settings.voiceSpeaker;
  const engineLabel =
    VOICE_ASSISTANT_TTS_ENGINE_OPTIONS.find((o) => o.id === settings.ttsEngine)?.label ||
    settings.ttsEngine;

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

          <Box
            sx={{
              mt: 2.5,
              display: 'flex',
              flexDirection: { xs: 'column', sm: 'row' },
              gap: 2,
              alignItems: { sm: 'flex-start' },
              flexWrap: 'wrap',
            }}
          >
            <Box sx={{ maxWidth: { xs: '100%', sm: 260 }, minWidth: { sm: 220 }, flex: { sm: '0 0 auto' }, width: { xs: '100%', sm: 'auto' } }}>
              <TextField
                fullWidth
                size="small"
                label={
                  <HelpLabel
                    text="Фраза активации"
                    help="Слово, после которого помощник начинает слушать команду. По умолчанию: астра."
                    ariaLabel="Справка: фраза активации"
                  />
                }
                value={settings.wakeWord}
                onChange={(e) => patch({ wakeWord: e.target.value })}
                InputLabelProps={{ shrink: true }}
                sx={fieldSx}
              />
            </Box>
            <Box sx={{ maxWidth: { xs: '100%', sm: 236 }, minWidth: { sm: 200 }, flex: { sm: '0 0 auto' }, width: { xs: '100%', sm: 'auto' } }}>
              <TextField
                fullWidth
                size="small"
                label={
                  <HelpLabel
                    text="Язык распознавания"
                    help="На каком языке помощник слушает вашу речь. По умолчанию: русский."
                    ariaLabel="Справка: язык распознавания"
                  />
                }
                value={languageLabel}
                onClick={(e) => setLanguagePopoverAnchor(e.currentTarget)}
                InputLabelProps={{ shrink: true }}
                InputProps={{
                  readOnly: true,
                  endAdornment: (
                    <ExpandMoreIcon
                      sx={{
                        ...dropdownChevronSx,
                        transform: languagePopoverAnchor ? 'rotate(180deg)' : 'none',
                        cursor: 'pointer',
                      }}
                    />
                  ),
                }}
                sx={{
                  ...fieldSx,
                  '& .MuiOutlinedInput-root': { cursor: 'pointer' },
                  '& .MuiOutlinedInput-input': { cursor: 'pointer' },
                }}
              />
              <Popover
                open={Boolean(languagePopoverAnchor)}
                anchorEl={languagePopoverAnchor}
                onClose={() => setLanguagePopoverAnchor(null)}
                anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
                transformOrigin={{ vertical: 'top', horizontal: 'left' }}
                slotProps={{ paper: { sx: getDropdownPopoverPaperSx(languagePopoverAnchor, isDarkMode) } }}
              >
                <Box sx={{ py: 0.5, maxHeight: 280, overflowY: 'auto' }}>
                  {languageOptions.map((lang) => (
                    <Box
                      key={lang.id}
                      onClick={() => {
                        patch({ language: lang.id });
                        setLanguagePopoverAnchor(null);
                      }}
                      sx={{
                        ...dropdownItemSx,
                        ...getDropdownItemStateSx(isDarkMode, settings.language === lang.id),
                      }}
                    >
                      {lang.label}
                    </Box>
                  ))}
                </Box>
              </Popover>
            </Box>
          </Box>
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
          {voiceEnrolled && (
            <Alert severity="success" sx={{ mb: 2 }}>
              Слепок голоса сохранён. Помощник слушает только вас, даже после перезапуска.
            </Alert>
          )}
          <List sx={{ p: 0, mb: 2 }}>
          {(voiceLines.length ? voiceLines : [
            'Астра, какая сегодня погода и какие у меня встречи?',
            'Астра, открой новый чат и найди вчерашнее обсуждение.',
            'Астра, поставь таймер на десять минут и напомни размяться.',
          ]).map((line, i, lines) => (
            <Box key={line}>
            <ListItem
              sx={{
                px: 0,
                py: 1.5,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 2,
              }}
            >
              <ListItemText
                primary={`${i + 1}. ${line}`}
                primaryTypographyProps={{ variant: 'body2' }}
              />
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexShrink: 0 }}>
              {voiceClips[i] && (
                <Chip size="small" color="success" label="есть запись" />
              )}
              <Button
                size="small"
                variant={voiceRecIdx === i ? 'contained' : 'outlined'}
                color={voiceRecIdx === i ? 'error' : 'primary'}
                startIcon={<MicIcon />}
                disabled={voiceRecIdx !== null && voiceRecIdx !== i}
                sx={{ minWidth: 132 }}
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
              </Box>
            </ListItem>
            {i < lines.length - 1 && <Divider />}
            </Box>
          ))}
          </List>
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

          <List sx={{ p: 0 }}>
            <ListItem
              sx={{
                px: 0,
                py: 2,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <ListItemText
                primary={
                  <HelpLabel
                    text="Голос Silero"
                    help="Каким голосом Silero озвучивать ответы помощника."
                    ariaLabel="Справка: голос Silero"
                  />
                }
                primaryTypographyProps={{ variant: 'body1', fontWeight: 500 }}
              />
              <Box sx={{ minWidth: 280 }}>
                <Box
                  onClick={(e) => setVoicePopoverAnchor(e.currentTarget)}
                  sx={dropdownTriggerSx}
                >
                  <Typography sx={dropdownTriggerTextSx}>{voiceLabel}</Typography>
                  <ExpandMoreIcon
                    sx={{
                      ...dropdownChevronSx,
                      transform: voicePopoverAnchor ? 'rotate(180deg)' : 'none',
                    }}
                  />
                </Box>
                <Popover
                  open={Boolean(voicePopoverAnchor)}
                  anchorEl={voicePopoverAnchor}
                  onClose={() => setVoicePopoverAnchor(null)}
                  anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
                  transformOrigin={{ vertical: 'top', horizontal: 'left' }}
                  slotProps={{ paper: { sx: getDropdownPopoverPaperSx(voicePopoverAnchor, isDarkMode) } }}
                >
                  <Box sx={{ py: 0.5 }}>
                    {SILERO_VOICE_OPTIONS.map((voice) => (
                      <Box
                        key={voice.id}
                        onClick={() => {
                          patch({ voiceSpeaker: voice.id });
                          setVoicePopoverAnchor(null);
                        }}
                        sx={{
                          ...dropdownItemSx,
                          ...getDropdownItemStateSx(isDarkMode, settings.voiceSpeaker === voice.id),
                        }}
                      >
                        {voice.label}
                      </Box>
                    ))}
                  </Box>
                </Popover>
              </Box>
            </ListItem>

            <Divider />

            <ListItem
              sx={{
                px: 0,
                py: 2,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <ListItemText
                primary={
                  <HelpLabel
                    text="Движок TTS"
                    help="Какой движок озвучивает ответы: браузер, Silero или ваш голос."
                    ariaLabel="Справка: движок TTS"
                  />
                }
                primaryTypographyProps={{ variant: 'body1', fontWeight: 500 }}
              />
              <Box sx={{ minWidth: 280 }}>
                <Box
                  onClick={(e) => setEnginePopoverAnchor(e.currentTarget)}
                  sx={dropdownTriggerSx}
                >
                  <Typography sx={dropdownTriggerTextSx}>{engineLabel}</Typography>
                  <ExpandMoreIcon
                    sx={{
                      ...dropdownChevronSx,
                      transform: enginePopoverAnchor ? 'rotate(180deg)' : 'none',
                    }}
                  />
                </Box>
                <Popover
                  open={Boolean(enginePopoverAnchor)}
                  anchorEl={enginePopoverAnchor}
                  onClose={() => setEnginePopoverAnchor(null)}
                  anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
                  transformOrigin={{ vertical: 'top', horizontal: 'left' }}
                  slotProps={{ paper: { sx: getDropdownPopoverPaperSx(enginePopoverAnchor, isDarkMode) } }}
                >
                  <Box sx={{ py: 0.5 }}>
                    {VOICE_ASSISTANT_TTS_ENGINE_OPTIONS.map((engine) => (
                      <Box
                        key={engine.id}
                        onClick={() => {
                          patch({ ttsEngine: engine.id });
                          setEnginePopoverAnchor(null);
                        }}
                        sx={{
                          ...dropdownItemSx,
                          ...getDropdownItemStateSx(isDarkMode, settings.ttsEngine === engine.id),
                        }}
                      >
                        {engine.label}
                      </Box>
                    ))}
                  </Box>
                </Popover>
              </Box>
            </ListItem>
          </List>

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
          {profileExists && (
            <Alert severity="success" sx={{ mb: 1 }}>
              Ваш голос записан и используется для озвучки OmniVoice
              {settings.ttsEngine === 'omnivoice' ? '.' : '. Чтобы включить его, выберите «Мой голос (OmniVoice)» в движке TTS.'}
            </Alert>
          )}
          {!profileExists && settings.ttsEngine === 'omnivoice' && (
            <Alert severity="warning" sx={{ mb: 1 }}>
              Выбран движок «Мой голос (OmniVoice)», но образец не найден. Запишите голос ещё раз.
            </Alert>
          )}
          {(ttsStatus?.omnivoice?.hint || ttsStatus?.omnivoice?.error) && (
            <Alert
              severity={ttsStatus?.omnivoice?.available ? 'info' : 'warning'}
              sx={{ mb: 1 }}
            >
              {ttsStatus?.omnivoice?.hint || ttsStatus?.omnivoice?.error}
            </Alert>
          )}

          <Box sx={{ mt: 2, mb: 2.5, maxWidth: { xs: '100%', sm: 360 } }}>
            <TextField
              fullWidth
              size="small"
              label={
                <HelpLabel
                  text="Текст образца"
                  help="Необязательно. Напишите фразу, которую произнесёте при записи — так голос получится точнее."
                  ariaLabel="Справка: текст образца"
                />
              }
              value={refText}
              onChange={(e) => setRefText(e.target.value)}
              placeholder="Например: Привет, это мой голос"
              InputLabelProps={{ shrink: true }}
              sx={fieldSx}
            />
          </Box>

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
    </Box>
  );
}
