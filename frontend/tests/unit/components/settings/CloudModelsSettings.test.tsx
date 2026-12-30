import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mockUseAuth = jest.fn();
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));
jest.mock('@/config/api', () => ({
  authFetch: (...args: unknown[]) =>
    (require('@tests/unit/helpers/authFetchMock').authFetchMock as (...x: unknown[]) => unknown)(...args),
  getApiUrl: (path: string) => `http://api.test${path}`,
}));

import CloudModelsSettings from '@/components/settings/CloudModelsSettings';

const fetchMock = jest.fn();

const openai = {
  id: 'openai',
  title: 'OpenAI (GPT)',
  kind: 'openai',
  base_url: 'https://api.openai.com',
  hint: 'Ключ с platform.openai.com',
  alt_base_urls: [],
  custom: false,
  enabled: false,
  models: [],
  api_key_set: false,
  api_key_preview: null,
  api_key_source: null,
};

const anthropic = {
  ...openai,
  id: 'anthropic',
  title: 'Anthropic (Claude)',
  kind: 'anthropic',
  base_url: 'https://api.anthropic.com',
};

function jsonResponse(data: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => data };
}

beforeEach(() => {
  jest.clearAllMocks();
  fetchMock.mockReset();
  (global as unknown as { fetch: jest.Mock }).fetch = fetchMock;
  mockUseAuth.mockReturnValue({ user: { is_admin: true } });
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = (init?.method || 'GET').toUpperCase();
    if (method === 'GET' && String(url).endsWith('/api/llm-providers/cloud')) {
      return jsonResponse({ can_edit: true, presets: [openai, anthropic], custom: [] });
    }
    if (method === 'PUT' && String(url).includes('/api/llm-providers/cloud/openai')) {
      return jsonResponse({ ...openai, enabled: true, api_key_set: true, api_key_preview: 'sk-l…9876' });
    }
    return jsonResponse({}, false, 500);
  });
});

it('uses one key form and adds the selected API', async () => {
  render(<CloudModelsSettings />);

  expect(await screen.findByText('Пока нет подключённых API.')).toBeInTheDocument();
  expect(screen.getByLabelText('Справка: модели по API')).toBeInTheDocument();
  expect(screen.queryByText(/Локальные модели остаются доступны/)).not.toBeInTheDocument();
  expect(await screen.findByLabelText('API-ключ')).toBeInTheDocument();
  expect(screen.getAllByLabelText('API-ключ')).toHaveLength(1);
  expect(screen.getAllByLabelText('Справка: адрес API').length).toBeGreaterThan(0);
  expect(screen.getAllByLabelText('Справка: модели').length).toBeGreaterThan(0);
  expect(screen.queryByText('Без /v1 в конце — этот путь добавляется автоматически')).not.toBeInTheDocument();
  expect(screen.queryByText('Необязательно. Если список API недоступен, укажите id через запятую')).not.toBeInTheDocument();
  expect(screen.queryByText('Anthropic (Claude)')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Сервис' })).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('API-ключ'), { target: { value: 'sk-live-cloud-SECRET-9876' } });
  fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));

  await waitFor(() => {
    const put = fetchMock.mock.calls.find((call) => (call[1]?.method || 'GET') === 'PUT');
    expect(put).toBeTruthy();
    expect(String(put[0])).toContain('/api/llm-providers/cloud/openai');
    expect(JSON.parse(put[1].body).api_key).toBe('sk-live-cloud-SECRET-9876');
  });
  expect(await screen.findByText('Подключение сохранено. Модели появятся в списке моделей чата.')).toBeInTheDocument();
});

it('hides key editing for a non-admin user', async () => {
  mockUseAuth.mockReturnValue({ user: { is_admin: false } });
  render(<CloudModelsSettings />);

  expect(await screen.findByText('API-ключи облачных моделей может добавить администратор.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Добавить' })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('API-ключ')).not.toBeInTheDocument();
});
