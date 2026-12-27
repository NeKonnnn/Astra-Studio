import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { authFetch, getApiUrl } from '../config/api';
import { ASTRA_OPEN_SETTINGS_SECTION } from '../constants/hotkeys';
import {
  areNotificationsEnabled,
  showBrowserNotification,
} from '../utils/browserNotifications';
import StatusToast from './StatusToast';

const DISMISS_KEY = 'astra_update_dismissed_version';
const BROWSER_NOTIFIED_KEY = 'astra_update_browser_notified_version';
const POLL_MS = 60_000;

type CheckResult = {
  local_version?: string;
  remote_version?: string | null;
  update_available?: boolean;
  notify_enabled?: boolean;
};

function readStoredVersion(key: string): string {
  try {
    return localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function writeStoredVersion(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // private mode / quota
  }
}

/**
 * Следит за GitHub через backend и показывает постоянное уведомление,
 * если на сервере уже есть более новая VERSION.
 */
export default function AppUpdateBanner() {
  const { isAuthenticated, isLoading } = useAuth();
  const [info, setInfo] = useState<CheckResult | null>(null);
  const [hiddenVersion, setHiddenVersion] = useState(() => readStoredVersion(DISMISS_KEY));
  const notifiedRef = useRef('');

  const poll = useCallback(async () => {
    try {
      const res = await authFetch(getApiUrl('/api/admin/updates/check'));
      if (!res.ok) return;
      setInfo((await res.json()) as CheckResult);
    } catch {
      // GitHub или backend временно недоступны — уведомление просто не показываем.
    }
  }, []);

  useEffect(() => {
    if (isLoading || !isAuthenticated) {
      setInfo(null);
      return undefined;
    }
    void poll();
    const id = window.setInterval(() => {
      void poll();
    }, POLL_MS);
    const onFocus = () => {
      void poll();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [isAuthenticated, isLoading, poll]);

  const remote = (info?.remote_version || '').trim();
  const local = (info?.local_version || '').trim();
  const available = Boolean(
    info?.update_available && remote && info?.notify_enabled !== false,
  );
  const visible = available && hiddenVersion !== remote;

  useEffect(() => {
    if (!visible || !remote) return;
    if (notifiedRef.current === remote) return;
    notifiedRef.current = remote;
    if (readStoredVersion(BROWSER_NOTIFIED_KEY) === remote) return;
    if (!areNotificationsEnabled()) return;
    showBrowserNotification('Доступно обновление AstraStudio', {
      body: `На GitHub вышла версия ${remote}. Нужно подкачать обновление.`,
      tag: 'astra-app-update',
    });
    writeStoredVersion(BROWSER_NOTIFIED_KEY, remote);
  }, [visible, remote]);

  if (!visible) return null;

  const message = local
    ? `На GitHub вышла версия ${remote}. Сейчас установлена ${local}. Нужно подкачать обновление.`
    : `На GitHub вышла версия ${remote}. Нужно подкачать обновление.`;

  return (
    <StatusToast
      type="warning"
      message={message}
      onClose={() => {
        writeStoredVersion(DISMISS_KEY, remote);
        setHiddenVersion(remote);
      }}
      actionLabel="Открыть"
      onAction={() => {
        window.dispatchEvent(
          new CustomEvent(ASTRA_OPEN_SETTINGS_SECTION, { detail: { section: 'about' } }),
        );
      }}
      ariaLabel="Закрыть уведомление об обновлении"
      fixed
      autoDismissMs={null}
    />
  );
}
