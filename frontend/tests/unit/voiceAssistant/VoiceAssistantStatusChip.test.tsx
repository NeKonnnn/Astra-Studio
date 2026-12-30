import '@testing-library/jest-dom';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import VoiceAssistantStatusChip from '@/voiceAssistant/VoiceAssistantStatusChip';
import type { VoiceAssistantStatus } from '@/voiceAssistant/types';

const STATUS: VoiceAssistantStatus = {
  phase: 'listening_wake',
  engine: 'webspeech',
};

function clickHeadphones(name: string) {
  const btn = screen.getByRole('button', { name });
  fireEvent.mouseDown(btn, { button: 0, clientX: 20, clientY: 20 });
  fireEvent.mouseUp(window, { button: 0, clientX: 20, clientY: 20 });
}

describe('VoiceAssistantStatusChip', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('сворачивает окно по клику на наушники и оставляет кнопку', () => {
    render(<VoiceAssistantStatusChip enabled status={STATUS} />);
    expect(screen.getByText(/История пуста/)).toBeInTheDocument();

    clickHeadphones('Свернуть голосового помощника');

    expect(screen.queryByText(/История пуста/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Развернуть голосового помощника' })).toBeInTheDocument();
    expect(localStorage.getItem('astra_voice_assistant_widget_collapsed')).toBe('1');
  });

  it('повторный клик по наушникам раскрывает окно', () => {
    render(<VoiceAssistantStatusChip enabled status={STATUS} />);
    clickHeadphones('Свернуть голосового помощника');
    clickHeadphones('Развернуть голосового помощника');
    expect(screen.getByText(/История пуста/)).toBeInTheDocument();
    expect(localStorage.getItem('astra_voice_assistant_widget_collapsed')).toBe('0');
  });

  it('не дублирует последний ответ под историей', () => {
    localStorage.setItem(
      'astra_voice_assistant_history_v1',
      JSON.stringify([
        { id: '1', role: 'user', text: 'какая сейчас погода в москве', at: 1 },
        { id: '2', role: 'assistant', text: 'В Москве около нуля.', at: 2 },
      ]),
    );
    render(
      <VoiceAssistantStatusChip
        enabled
        status={{ ...STATUS, lastAnswer: 'В Москве около нуля.' }}
      />,
    );
    expect(screen.getAllByText('В Москве около нуля.')).toHaveLength(1);
  });

  it('не сворачивает окно, если наушники перетащили', () => {
    render(<VoiceAssistantStatusChip enabled status={STATUS} />);
    const btn = screen.getByRole('button', { name: 'Свернуть голосового помощника' });
    fireEvent.mouseDown(btn, { button: 0, clientX: 20, clientY: 20 });
    fireEvent.mouseMove(window, { clientX: 80, clientY: 90 });
    fireEvent.mouseUp(window, { clientX: 80, clientY: 90 });
    fireEvent.click(btn);
    expect(screen.getByText(/История пуста/)).toBeInTheDocument();
  });
});
