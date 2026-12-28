import '@testing-library/jest-dom';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import ChatGearVoiceAssistantPanel from '@/components/ChatGearVoiceAssistantPanel';
import { loadVoiceAssistantSettings } from '@/voiceAssistant/settings';

describe('ChatGearVoiceAssistantPanel', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('включает и выключает голосового помощника', () => {
    render(<ChatGearVoiceAssistantPanel isDarkMode={false} />);
    const toggle = screen.getByRole('switch', { name: /Включить голосового помощника/i });
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(loadVoiceAssistantSettings().enabled).toBe(true);

    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(loadVoiceAssistantSettings().enabled).toBe(false);
  });
});
