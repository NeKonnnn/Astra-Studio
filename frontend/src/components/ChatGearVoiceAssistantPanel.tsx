import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Box, FormControlLabel, Switch, Typography } from '@mui/material';
import HeadsetMicIcon from '@mui/icons-material/HeadsetMic';
import { CHAT_GEAR_SCROLL_AREA_NO_VISIBLE_SCROLLBAR_SX, MENU_ACTION_TEXT_SIZE } from '../constants/menuStyles';
import { loadVoiceAssistantSettings, updateVoiceAssistantSettings } from '../voiceAssistant/settings';
import { expandVoiceAssistantWidget } from '../voiceAssistant/VoiceAssistantStatusChip';
import { VOICE_ASSISTANT_SETTINGS_CHANGED } from '../voiceAssistant/types';

interface ChatGearVoiceAssistantPanelProps {
  isDarkMode: boolean;
}

export default function ChatGearVoiceAssistantPanel({ isDarkMode }: ChatGearVoiceAssistantPanelProps) {
  const [enabled, setEnabled] = useState(() => loadVoiceAssistantSettings().enabled);
  const text = isDarkMode ? 'rgba(255,255,255,0.92)' : 'rgba(0,0,0,0.87)';
  const muted = isDarkMode ? 'rgba(255,255,255,0.62)' : 'rgba(0,0,0,0.55)';

  useEffect(() => {
    const sync = () => setEnabled(loadVoiceAssistantSettings().enabled);
    window.addEventListener(VOICE_ASSISTANT_SETTINGS_CHANGED, sync);
    return () => window.removeEventListener(VOICE_ASSISTANT_SETTINGS_CHANGED, sync);
  }, []);

  const toggle = useCallback((_: React.ChangeEvent<HTMLInputElement>, checked: boolean) => {
    setEnabled(checked);
    updateVoiceAssistantSettings({ enabled: checked });
    if (checked) expandVoiceAssistantWidget();
  }, []);

  return (
    <Box
      data-testid="gear-voice-assistant"
      sx={{
        p: 1.5,
        display: 'flex',
        flexDirection: 'column',
        gap: 1.25,
        overflowY: 'auto',
        ...CHAT_GEAR_SCROLL_AREA_NO_VISIBLE_SCROLLBAR_SX,
      }}
    >
      <Typography sx={{ fontWeight: 600, fontSize: MENU_ACTION_TEXT_SIZE, color: text }}>
        Голосовой помощник
      </Typography>

      <FormControlLabel
        control={<Switch checked={enabled} onChange={toggle} color="primary" />}
        label={
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
            <HeadsetMicIcon sx={{ fontSize: 18, color: muted }} />
            <Typography sx={{ fontSize: MENU_ACTION_TEXT_SIZE, color: text }}>
              Включить голосового помощника
            </Typography>
          </Box>
        }
      />

      <Alert severity="info" sx={{ fontSize: '0.78rem', py: 0.5 }}>
        Когда помощник включён, на экране появляется окно с наушниками. Нажмите на наушники, чтобы
        свернуть окно; кнопку можно перетаскивать по всему экрану.
      </Alert>
    </Box>
  );
}
