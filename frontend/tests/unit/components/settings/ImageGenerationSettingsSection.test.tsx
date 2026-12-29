import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';

const mockShowNotification = jest.fn();
jest.mock('@/contexts/AppContext', () => ({
  useAppActions: () => ({ showNotification: mockShowNotification }),
}));
jest.mock('@/config/api', () => ({
  authFetch: (...a: unknown[]) =>
    (require('@tests/unit/helpers/authFetchMock').authFetchMock as (...x: unknown[]) => unknown)(...a),
  getApiUrl: (p: string) => `http://api.test${p}`,
  getAuthFetchHeaders: (extra?: Record<string, string>) => ({
    ...(extra || {}),
    Authorization: 'Bearer test-token',
  }),
}));

import ImageGenerationSettingsSection from '@/components/settings/ImageGenerationSettingsSection';

const fetchMock = jest.fn();

const statusPayload = {
  enabled: true,
  configured: true,
  comfyui_reachable: false,
  comfyui_error: 'нет ответа',
  has_node_map: true,
  comfyui_public_url: 'http://localhost:8188',
  available_checkpoints: [],
};

function jsonResponse(data: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => data };
}

beforeEach(() => {
  jest.clearAllMocks();
  Element.prototype.scrollIntoView = jest.fn();
  (global as unknown as { fetch: jest.Mock }).fetch = fetchMock;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) => {
    const path = String(url);
    if (path.endsWith('/api/image-generation/status')) return jsonResponse(statusPayload);
    if (path.endsWith('/api/image-generation/presets')) {
      return jsonResponse({ presets: [], default_preset_id: '' });
    }
    if (path.endsWith('/api/image-generation/workflows')) return jsonResponse([]);
    return jsonResponse({}, false, 404);
  });
});

describe('ImageGenerationSettingsSection', () => {
  it('loads status with the session request and embeds the public ComfyUI URL', async () => {
    render(<ImageGenerationSettingsSection openComfyUiTab />);

    await waitFor(() => {
      expect(screen.getByText(/ComfyUI недоступен/)).toBeInTheDocument();
    });

    expect(screen.queryByText(/image_generation.enabled/)).not.toBeInTheDocument();
    const frame = screen.getByTitle('ComfyUI') as HTMLIFrameElement;
    expect(frame.getAttribute('src')).toBe('http://localhost:8188');

    const statusCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/api/image-generation/status'));
    expect(statusCall).toBeTruthy();
    expect(statusCall?.[1]?.headers?.Authorization).toBe('Bearer test-token');
  });

  it('does not claim generation is disabled when the status request fails', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      const path = String(url);
      if (path.endsWith('/api/image-generation/status')) return jsonResponse({ detail: 'no' }, false, 401);
      if (path.endsWith('/api/image-generation/presets')) {
        return jsonResponse({ presets: [], default_preset_id: '' });
      }
      if (path.endsWith('/api/image-generation/workflows')) return jsonResponse([]);
      return jsonResponse({}, false, 404);
    });

    render(<ImageGenerationSettingsSection />);

    await waitFor(() => {
      expect(screen.getByText('Не удалось получить статус генерации изображений.')).toBeInTheDocument();
    });
    expect(screen.queryByText(/image_generation.enabled/)).not.toBeInTheDocument();
  });
});
