import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Box,
  Chip,
  IconButton,
  Paper,
  Typography,
  Tooltip,
} from '@mui/material';
import MicIcon from '@mui/icons-material/Mic';
import MicOffIcon from '@mui/icons-material/MicOff';
import RecordVoiceOverIcon from '@mui/icons-material/RecordVoiceOver';
import HeadsetMicIcon from '@mui/icons-material/HeadsetMic';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined';
import type { VoiceAssistantStatus } from './types';
import {
  VA_HISTORY_CHANGED,
  clearVaHistory,
  loadVaHistory,
  type VaHistoryEntry,
} from './conversationHistory';
import { ASTRA_OPEN_SETTINGS_SECTION } from '../constants/hotkeys';

const PHASE_LABEL: Record<VoiceAssistantStatus['phase'], string> = {
  idle: 'Выкл',
  listening_wake: 'Микрофон слушает',
  capturing_command: 'Записываю команду',
  executing: 'Выполняю',
  speaking: 'Отвечаю',
};

const POS_KEY = 'astra_voice_assistant_widget_pos';
const COLLAPSED_KEY = 'astra_voice_assistant_widget_collapsed';
export const VA_WIDGET_EXPAND = 'astrachat:voice-assistant-widget-expand';
const MARGIN = 8;
const FAB_SIZE = 52;
const HEADPHONES_OFFSET = 6;

type Pos = { x: number; y: number };

function loadPos(): Pos | null {
  try {
    const raw = localStorage.getItem(POS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as { x?: unknown; y?: unknown };
    const x = Number(p.x);
    const y = Number(p.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y };
  } catch {
    return null;
  }
}

function savePos(pos: Pos): void {
  try {
    localStorage.setItem(POS_KEY, JSON.stringify(pos));
  } catch {
    /* ignore */
  }
}

export function loadVoiceAssistantWidgetCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveVoiceAssistantWidgetCollapsed(collapsed: boolean): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0');
  } catch {
    /* ignore */
  }
}

/** Раскрыть окно виджета, например при включении помощника из «Инструментов». */
export function expandVoiceAssistantWidget(): void {
  saveVoiceAssistantWidgetCollapsed(false);
  window.dispatchEvent(new CustomEvent(VA_WIDGET_EXPAND));
}

function clampPos(x: number, y: number, w: number, h: number): Pos {
  const maxX = Math.max(MARGIN, window.innerWidth - w - MARGIN);
  const maxY = Math.max(MARGIN, window.innerHeight - h - MARGIN);
  return {
    x: Math.min(maxX, Math.max(MARGIN, x)),
    y: Math.min(maxY, Math.max(MARGIN, y)),
  };
}

function formatTime(at: number): string {
  try {
    return new Date(at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

type Props = {
  status: VoiceAssistantStatus;
  enabled: boolean;
  onToggleMic?: () => void;
};

export default function VoiceAssistantStatusChip({ status, enabled, onToggleMic }: Props) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const headphonesRef = useRef<HTMLButtonElement | null>(null);
  const historyEndRef = useRef<HTMLDivElement | null>(null);
  const pendingHeadphonesPos = useRef<Pos | null>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
    headphones: boolean;
  } | null>(null);

  const [pos, setPos] = useState<Pos | null>(() => loadPos());
  const [dragging, setDragging] = useState(false);
  const [collapsed, setCollapsed] = useState(() => loadVoiceAssistantWidgetCollapsed());
  const [historyOpen, setHistoryOpen] = useState(true);
  const [history, setHistory] = useState<VaHistoryEntry[]>(() => loadVaHistory());

  const micMuted = Boolean(status.micMuted);
  const color = micMuted
    ? 'error'
    : status.phase === 'capturing_command'
      ? 'warning'
      : 'success';

  const icon = micMuted ? (
    <MicOffIcon fontSize="small" />
  ) : status.phase === 'capturing_command' || status.phase === 'speaking' || status.phase === 'executing' ? (
    <RecordVoiceOverIcon fontSize="small" />
  ) : (
    <MicIcon fontSize="small" />
  );

  const chipLabel = micMuted ? 'Микрофон выкл' : PHASE_LABEL[status.phase];

  const lastHistoryText = history.length ? history[history.length - 1]?.text : '';
  const liveHeard = status.lastHeard || '';
  const transcript =
    (status.lastAnswer && status.lastAnswer !== lastHistoryText ? status.lastAnswer : '') ||
    (liveHeard && liveHeard !== lastHistoryText ? liveHeard : '') ||
    '';

  useEffect(() => {
    const onHist = () => setHistory(loadVaHistory());
    window.addEventListener(VA_HISTORY_CHANGED, onHist);
    return () => window.removeEventListener(VA_HISTORY_CHANGED, onHist);
  }, []);

  useEffect(() => {
    const onExpand = () => {
      setCollapsed(false);
      saveVoiceAssistantWidgetCollapsed(false);
    };
    window.addEventListener(VA_WIDGET_EXPAND, onExpand);
    return () => window.removeEventListener(VA_WIDGET_EXPAND, onExpand);
  }, []);

  useEffect(() => {
    if (historyOpen && !collapsed && typeof historyEndRef.current?.scrollIntoView === 'function') {
      historyEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [history, historyOpen, status.lastAnswer, collapsed]);

  const toggleCollapsed = useCallback(() => {
    const hp = headphonesRef.current;
    if (hp) {
      const rect = hp.getBoundingClientRect();
      pendingHeadphonesPos.current = { x: rect.left, y: rect.top };
    }
    setCollapsed((prev) => {
      const next = !prev;
      saveVoiceAssistantWidgetCollapsed(next);
      return next;
    });
  }, []);

  const ensureInViewport = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setPos((prev) => {
      const base =
        prev ??
        ({
          x: window.innerWidth - rect.width - 16,
          y: window.innerHeight - rect.height - 16,
        } as Pos);
      const next = clampPos(base.x, base.y, rect.width, rect.height);
      if (!prev || next.x !== prev.x || next.y !== prev.y) {
        savePos(next);
        return next;
      }
      return prev;
    });
  }, []);

  useLayoutEffect(() => {
    const target = pendingHeadphonesPos.current;
    const hp = headphonesRef.current;
    const root = rootRef.current;
    if (!target || !hp || !root) return;
    pendingHeadphonesPos.current = null;
    const hpRect = hp.getBoundingClientRect();
    const rootRect = root.getBoundingClientRect();
    const next = clampPos(
      rootRect.left + (target.x - hpRect.left),
      rootRect.top + (target.y - hpRect.top),
      rootRect.width,
      rootRect.height,
    );
    setPos(next);
    savePos(next);
  }, [collapsed]);

  useEffect(() => {
    if (!enabled) return undefined;
    const t = window.setTimeout(ensureInViewport, 0);
    const onResize = () => ensureInViewport();
    window.addEventListener('resize', onResize);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('resize', onResize);
    };
  }, [enabled, ensureInViewport, transcript, status.phase, historyOpen, history.length, collapsed]);

  const stopDragListenersRef = useRef<(() => void) | null>(null);
  const skipHeadphonesClickRef = useRef(false);

  useEffect(() => {
    return () => {
      stopDragListenersRef.current?.();
      stopDragListenersRef.current = null;
    };
  }, []);

  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    // Не начинаем drag с кнопок/скролла истории
    const target = e.target as HTMLElement;
    if (target.closest('[data-va-no-drag]')) return;
    const el = rootRef.current;
    if (!el) return;
    e.preventDefault();
    const rect = el.getBoundingClientRect();
    const current = pos ?? { x: rect.left, y: rect.top };
    if (!pos) setPos({ x: rect.left, y: rect.top });
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: current.x,
      origY: current.y,
      moved: false,
      headphones: Boolean(target.closest('[data-va-headphones]')),
    };
    setDragging(true);

    // Слушатели вешаем сразу: короткий клик может закончиться раньше, чем React
    // успеет повесить их из useEffect, и тогда окно не свернётся.
    stopDragListenersRef.current?.();
    const onMove = (ev: MouseEvent) => {
      const drag = dragRef.current;
      const node = rootRef.current;
      if (!drag || !node) return;
      const dx = ev.clientX - drag.startX;
      const dy = ev.clientY - drag.startY;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      const nodeRect = node.getBoundingClientRect();
      setPos(clampPos(drag.origX + dx, drag.origY + dy, nodeRect.width, nodeRect.height));
    };
    const onUp = () => {
      const drag = dragRef.current;
      const shouldToggle = Boolean(drag && drag.headphones && !drag.moved);
      dragRef.current = null;
      stopDragListenersRef.current?.();
      stopDragListenersRef.current = null;
      setDragging(false);
      setPos((now) => {
        if (now) savePos(now);
        return now;
      });
      if (drag?.headphones) skipHeadphonesClickRef.current = true;
      if (shouldToggle) toggleCollapsed();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    stopDragListenersRef.current = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  };

  if (!enabled) return null;

  const positionSx =
    pos != null
      ? { left: pos.x, top: pos.y, right: 'auto', bottom: 'auto' }
      : { right: 16, bottom: 16, left: 'auto', top: 'auto' };

  const headphonesButton = (
    <Tooltip title={collapsed ? 'Развернуть голосового помощника' : 'Свернуть голосового помощника'}>
      <Box
        component="button"
        type="button"
        ref={headphonesRef}
        data-va-headphones
        aria-label={collapsed ? 'Развернуть голосового помощника' : 'Свернуть голосового помощника'}
        onClick={() => {
          if (skipHeadphonesClickRef.current) {
            skipHeadphonesClickRef.current = false;
            return;
          }
          toggleCollapsed();
        }}
        sx={{
          position: collapsed ? 'relative' : 'absolute',
          left: collapsed ? 0 : -HEADPHONES_OFFSET,
          bottom: collapsed ? 'auto' : -HEADPHONES_OFFSET,
          width: FAB_SIZE,
          height: FAB_SIZE,
          borderRadius: '50%',
          border: 0,
          p: 0,
          bgcolor: micMuted ? 'error.main' : 'primary.main',
          color: 'primary.contrastText',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          boxShadow: 3,
          cursor: dragging ? 'grabbing' : 'grab',
          appearance: 'none',
        }}
      >
        <HeadsetMicIcon />
      </Box>
    </Tooltip>
  );

  return (
    <Box
      ref={rootRef}
      onMouseDown={onMouseDown}
      sx={{
        position: 'fixed',
        ...positionSx,
        zIndex: (t) => t.zIndex.snackbar + 2,
        width: collapsed ? FAB_SIZE : 360,
        height: collapsed ? FAB_SIZE : 'auto',
        maxWidth: 'calc(100vw - 24px)',
        cursor: dragging ? 'grabbing' : 'grab',
        userSelect: 'none',
        touchAction: 'none',
      }}
      title={collapsed ? 'Перетащите кнопку мышкой' : 'Перетащите виджет мышкой'}
    >
      {collapsed ? (
        headphonesButton
      ) : (
        <Paper
          elevation={dragging ? 10 : 6}
          sx={{
            position: 'relative',
            pl: 5.5,
            pr: 1.25,
            py: 1.25,
            bgcolor: 'background.paper',
            borderRadius: 3,
          }}
        >
          {headphonesButton}

          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 1 }}>
            <Tooltip
              title={
                micMuted
                  ? 'Включить прослушку микрофона'
                  : 'Выключить прослушку (ассистент останется включён)'
              }
            >
              <Chip
                data-va-no-drag
                icon={icon}
                label={chipLabel}
                color={color}
                size="small"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleMic?.();
                }}
                sx={{
                  cursor: 'pointer',
                  fontWeight: 600,
                  '&:hover': { filter: 'brightness(1.08)' },
                }}
              />
            </Tooltip>
            <Box sx={{ flex: 1 }} />
            <Tooltip title="Настройки голосового помощника">
              <IconButton
                data-va-no-drag
                size="small"
                onClick={(e) => {
                  e.stopPropagation();
                  window.dispatchEvent(
                    new CustomEvent(ASTRA_OPEN_SETTINGS_SECTION, {
                      detail: { section: 'voiceAssistant' },
                    }),
                  );
                }}
              >
                <SettingsOutlinedIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title={historyOpen ? 'Свернуть историю' : 'История'}>
              <IconButton
                data-va-no-drag
                size="small"
                onClick={(e) => {
                  e.stopPropagation();
                  setHistoryOpen((v) => !v);
                }}
              >
                {historyOpen ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
              </IconButton>
            </Tooltip>
            <Tooltip title="Очистить историю">
              <IconButton
                data-va-no-drag
                size="small"
                onClick={(e) => {
                  e.stopPropagation();
                  clearVaHistory();
                }}
              >
                <DeleteOutlineIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Box>

          {historyOpen && (
            <Box
              data-va-no-drag
              sx={{
                maxHeight: 220,
                overflowY: 'auto',
                mb: 1,
                pr: 0.5,
                cursor: 'default',
                borderRadius: 1,
                bgcolor: (t) => (t.palette.mode === 'dark' ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)'),
                p: 1,
              }}
              onMouseDown={(e) => e.stopPropagation()}
            >
              {history.length === 0 ? (
                <Typography variant="caption" color="text.secondary">
                  История пуста. Скажите wake-word и команду или вопрос.
                </Typography>
              ) : (
                history.slice(-40).map((entry) => (
                  <Box key={entry.id} sx={{ mb: 0.75 }}>
                    <Typography
                      variant="caption"
                      sx={{
                        fontWeight: 600,
                        color:
                          entry.role === 'user'
                            ? 'primary.main'
                            : entry.role === 'system'
                              ? 'text.secondary'
                              : 'success.main',
                      }}
                    >
                      {entry.role === 'user' ? 'Вы' : entry.role === 'assistant' ? 'Астра' : 'Система'}
                      {' · '}
                      {formatTime(entry.at)}
                    </Typography>
                    <Typography variant="body2" sx={{ wordBreak: 'break-word', lineHeight: 1.35 }}>
                      {entry.text}
                    </Typography>
                  </Box>
                ))
              )}
              <div ref={historyEndRef} />
            </Box>
          )}

          {transcript ? (
            <Typography variant="body2" sx={{ wordBreak: 'break-word', pointerEvents: 'none' }}>
              {transcript}
            </Typography>
          ) : (
            <Typography variant="caption" color="text.secondary" display="block" sx={{ pointerEvents: 'none' }}>
              Скажите wake-word · ответ озвучивается голосом браузера (auto)
            </Typography>
          )}
          {(status.engine !== 'none' || status.ttsEngine) && (
            <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 0.5, pointerEvents: 'none' }}>
              STT: {status.engine}
              {status.ttsEngine ? ` · TTS: ${status.ttsEngine}` : ''}
              {status.sileroBlocked ? ' · Silero blocked' : ''}
              {status.lastError ? ` · ${status.lastError}` : ''}
            </Typography>
          )}
        </Paper>
      )}
    </Box>
  );
}
