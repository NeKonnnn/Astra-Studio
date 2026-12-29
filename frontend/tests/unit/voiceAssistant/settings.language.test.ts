import {
  loadVoiceAssistantSettings,
  normalizeVoiceAssistantLanguage,
  saveVoiceAssistantSettings,
  DEFAULT_VOICE_ASSISTANT_SETTINGS,
} from '@/voiceAssistant/settings';

describe('normalizeVoiceAssistantLanguage', () => {
  it('оставляет BCP-47 из списка и поднимает короткие коды', () => {
    expect(normalizeVoiceAssistantLanguage('ru-RU')).toBe('ru-RU');
    expect(normalizeVoiceAssistantLanguage('en')).toBe('en-US');
    expect(normalizeVoiceAssistantLanguage('EN_us')).toBe('en-US');
    expect(normalizeVoiceAssistantLanguage('')).toBe('ru-RU');
  });

  it('сохраняет неизвестный код как есть', () => {
    expect(normalizeVoiceAssistantLanguage('nl-NL')).toBe('nl-NL');
  });
});

describe('voice assistant settings language', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('читает старое значение ru как ru-RU', () => {
    localStorage.setItem(
      'astra_voice_assistant_settings',
      JSON.stringify({ ...DEFAULT_VOICE_ASSISTANT_SETTINGS, language: 'ru' }),
    );
    expect(loadVoiceAssistantSettings().language).toBe('ru-RU');
  });

  it('сохраняет выбранный язык распознавания', () => {
    saveVoiceAssistantSettings({ ...DEFAULT_VOICE_ASSISTANT_SETTINGS, language: 'en-US' });
    expect(loadVoiceAssistantSettings().language).toBe('en-US');
  });
});
