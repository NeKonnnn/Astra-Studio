import {
  looksLikeIncompleteVoiceCommand,
  looksLikeVoiceCommand,
} from '@/voiceAssistant/commandShape';

describe('looksLikeVoiceCommand', () => {
  it('treats free questions as non-commands', () => {
    expect(looksLikeVoiceCommand('какая погода в москве')).toBe(false);
    expect(looksLikeVoiceCommand('что такое RAG')).toBe(false);
    expect(looksLikeVoiceCommand('как работает помощник')).toBe(false);
  });

  it('keeps UI commands for remote parse', () => {
    expect(looksLikeVoiceCommand('открой пожалуйста настройки чатов')).toBe(true);
    expect(looksLikeVoiceCommand('создай новый диалог')).toBe(true);
    expect(looksLikeVoiceCommand('выбери агента юрист')).toBe(true);
    expect(looksLikeVoiceCommand('скажи привет')).toBe(true);
    expect(looksLikeVoiceCommand('покажи список агентов')).toBe(true);
    expect(looksLikeVoiceCommand('пожалуйста открой настройки')).toBe(true);
  });

  it('waits when Web Speech finalizes a bare command verb', () => {
    expect(looksLikeIncompleteVoiceCommand('открой')).toBe(true);
    expect(looksLikeIncompleteVoiceCommand('создай')).toBe(true);
    expect(looksLikeIncompleteVoiceCommand('открой браузер')).toBe(false);
    expect(looksLikeIncompleteVoiceCommand('стоп')).toBe(false);
    expect(looksLikeIncompleteVoiceCommand('настройки')).toBe(false);
  });
});
