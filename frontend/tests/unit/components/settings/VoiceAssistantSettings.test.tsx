import '@testing-library/jest-dom';
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import VoiceAssistantSettings from '@/components/settings/VoiceAssistantSettings';
import { loadVoiceAssistantSettings } from '@/voiceAssistant/settings';
import { fetchVoiceIdStatus } from '@/voiceAssistant/voiceCheck';
import { fetchVoiceProfile } from '@/voiceAssistant/voiceProfile';

jest.mock('@/contexts/AppContext', () => ({
  useAppActions: () => ({ showNotification: jest.fn() }),
}));

jest.mock('@/voiceAssistant/voiceCheck', () => ({
  fetchVoiceIdStatus: jest.fn(),
}));

jest.mock('@/voiceAssistant/voiceProfile', () => ({
  fetchVoiceProfile: jest.fn(),
}));

const fetchVoiceIdStatusMock = fetchVoiceIdStatus as jest.MockedFunction<typeof fetchVoiceIdStatus>;
const fetchVoiceProfileMock = fetchVoiceProfile as jest.MockedFunction<typeof fetchVoiceProfile>;

describe('VoiceAssistantSettings', () => {
  beforeEach(() => {
    localStorage.clear();
    global.fetch = jest.fn(async () => ({
      ok: false,
      json: async () => ({}),
    })) as unknown as typeof fetch;
    fetchVoiceIdStatusMock.mockResolvedValue({ enrolled: false, model_ready: false, lines: [] });
    fetchVoiceProfileMock.mockResolvedValue({ exists: false });
  });

  async function renderSettings() {
    const utils = render(<VoiceAssistantSettings isDarkMode={false} />);
    await waitFor(() => {
      expect(screen.getByText('Голос не записан')).toBeInTheDocument();
    });
    return utils;
  }

  it('показывает фразу активации, список языков и прячет примеры', async () => {
    await renderSettings();

    expect(screen.getAllByLabelText('Справка: фраза активации').length).toBeGreaterThan(0);
    expect(screen.getByDisplayValue('астра')).toBeInTheDocument();
    expect(screen.queryByText('Wake-word')).toBeNull();
    expect(screen.queryByText('BCP-47, по умолчанию ru-RU')).toBeNull();
    expect(screen.queryByText('Примеры')).toBeNull();
    expect(screen.getByDisplayValue('Русский')).toBeInTheDocument();
    expect(screen.getByText('Голос Silero')).toBeInTheDocument();
    expect(screen.getByText('Движок TTS')).toBeInTheDocument();
    expect(screen.getAllByText('Текст образца').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: 'Записать' })).toHaveLength(3);
  });

  it('показывает записанный голос и включает кнопки удаления', async () => {
    fetchVoiceIdStatusMock.mockResolvedValue({ enrolled: true, model_ready: true, lines: [] });
    fetchVoiceProfileMock.mockResolvedValue({ exists: true, ref_text: 'Привет' });

    render(<VoiceAssistantSettings isDarkMode={false} />);
    await waitFor(() => {
      expect(screen.getByText('Голос записан')).toBeInTheDocument();
    });
    expect(screen.getByText('Образец записан')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Забыть мой голос' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Удалить образец' })).toBeEnabled();
  });

  it('меняет язык распознавания через выпадающий список', async () => {
    await renderSettings();
    fireEvent.click(screen.getByDisplayValue('Русский'));
    fireEvent.click(await screen.findByText('English'));
    expect(loadVoiceAssistantSettings().language).toBe('en-US');
    expect(screen.getByDisplayValue('English')).toBeInTheDocument();
  });

  it('меняет голос Silero и движок TTS', async () => {
    await renderSettings();
    fireEvent.click(screen.getByText('Baya (ж)'));
    fireEvent.click(await screen.findByText('Xenia (ж)'));
    expect(loadVoiceAssistantSettings().voiceSpeaker).toBe('xenia');

    fireEvent.click(screen.getByText('Авто (браузер — быстрее)'));
    fireEvent.click(await screen.findByText('Только Silero'));
    expect(loadVoiceAssistantSettings().ttsEngine).toBe('silero');
  });
});
