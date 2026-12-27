import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import AppUpdateBanner from '@/components/AppUpdateBanner';
import { ASTRA_OPEN_SETTINGS_SECTION } from '@/constants/hotkeys';

let mockAuth: { isAuthenticated: boolean; isLoading: boolean };
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => mockAuth,
}));

const mockAuthFetch = jest.fn();
jest.mock('@/config/api', () => ({
  authFetch: (...a: unknown[]) => mockAuthFetch(...a),
  getApiUrl: (p: string) => `http://api.test${p}`,
}));

const mockShowBrowserNotification = jest.fn();
const mockAreNotificationsEnabled = jest.fn();
jest.mock('@/utils/browserNotifications', () => ({
  showBrowserNotification: (...a: unknown[]) => mockShowBrowserNotification(...a),
  areNotificationsEnabled: () => mockAreNotificationsEnabled(),
}));

function jsonResponse(body: unknown, ok = true) {
  return {
    ok,
    json: async () => body,
  };
}

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
};

beforeEach(() => {
  jest.useFakeTimers();
  localStorage.clear();
  mockAuth = { isAuthenticated: true, isLoading: false };
  mockAuthFetch.mockReset();
  mockShowBrowserNotification.mockReset();
  mockAreNotificationsEnabled.mockReset().mockReturnValue(false);
});

afterEach(() => {
  jest.useRealTimers();
});

describe('AppUpdateBanner', () => {
  it('не ходит в API, пока пользователь не вошёл', async () => {
    mockAuth = { isAuthenticated: false, isLoading: false };
    render(<AppUpdateBanner />);
    await flush();
    expect(mockAuthFetch).not.toHaveBeenCalled();
    expect(screen.queryByText(/подкачать обновление/)).toBeNull();
  });

  it('показывает уведомление, если GitHub-версия новее локальной', async () => {
    mockAuthFetch.mockResolvedValue(
      jsonResponse({
        local_version: '2.2.7.7',
        remote_version: '2.3.0',
        update_available: true,
        notify_enabled: true,
      }),
    );

    render(<AppUpdateBanner />);
    await flush();

    expect(mockAuthFetch).toHaveBeenCalledWith('http://api.test/api/admin/updates/check');
    expect(
      screen.getByText('На GitHub вышла версия 2.3.0. Сейчас установлена 2.2.7.7. Нужно подкачать обновление.'),
    ).toBeTruthy();
  });

  it('не показывает уведомление, если обновлений нет', async () => {
    mockAuthFetch.mockResolvedValue(
      jsonResponse({
        local_version: '2.2.7.7',
        remote_version: '2.2.7.7',
        update_available: false,
        notify_enabled: true,
      }),
    );

    render(<AppUpdateBanner />);
    await flush();

    expect(screen.queryByText(/подкачать обновление/)).toBeNull();
  });

  it('кнопка «Открыть» ведёт в раздел «О программе»', async () => {
    mockAuthFetch.mockResolvedValue(
      jsonResponse({
        local_version: '2.2.7.7',
        remote_version: '2.3.0',
        update_available: true,
        notify_enabled: true,
      }),
    );
    const onSection = jest.fn();
    window.addEventListener(ASTRA_OPEN_SETTINGS_SECTION, onSection);

    render(<AppUpdateBanner />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Открыть' }));

    expect(onSection).toHaveBeenCalledTimes(1);
    const event = onSection.mock.calls[0][0] as CustomEvent<{ section?: string }>;
    expect(event.detail.section).toBe('about');
    window.removeEventListener(ASTRA_OPEN_SETTINGS_SECTION, onSection);
  });

  it('закрытие прячет уведомление до следующей версии', async () => {
    mockAuthFetch.mockResolvedValue(
      jsonResponse({
        local_version: '2.2.7.7',
        remote_version: '2.3.0',
        update_available: true,
        notify_enabled: true,
      }),
    );

    const { unmount } = render(<AppUpdateBanner />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть уведомление об обновлении' }));
    expect(screen.queryByText(/подкачать обновление/)).toBeNull();
    expect(localStorage.getItem('astra_update_dismissed_version')).toBe('2.3.0');

    unmount();
    render(<AppUpdateBanner />);
    await flush();
    expect(screen.queryByText(/подкачать обновление/)).toBeNull();
  });

  it('шлёт браузерное уведомление один раз на версию, если они включены', async () => {
    mockAreNotificationsEnabled.mockReturnValue(true);
    mockAuthFetch.mockResolvedValue(
      jsonResponse({
        local_version: '2.2.7.7',
        remote_version: '2.3.0',
        update_available: true,
        notify_enabled: true,
      }),
    );

    render(<AppUpdateBanner />);
    await flush();

    expect(mockShowBrowserNotification).toHaveBeenCalledTimes(1);
    expect(mockShowBrowserNotification.mock.calls[0][0]).toBe('Доступно обновление AstraStudio');
  });
});
