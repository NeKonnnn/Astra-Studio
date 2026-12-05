import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Box } from '@mui/material';

type CodingResizeHandleProps = {
  /** Горизонтальный сплит: тянем ширину левой панели. */
  value: number;
  onChange: (next: number) => void;
  min: number;
  max: number;
  /** Если true — value в процентах контейнера; иначе px. */
  unit?: 'px' | '%';
  /** CSS-селектор контейнера для % (иначе берётся parent). */
  containerSelector?: string;
  /** Cursor-like видимая линия (дерево|код). Между чатом — обычно false. */
  showDivider?: boolean;
  'aria-label'?: string;
};

/**
 * Тонкий вертикальный drag-handle между панелями (чат|workbench или дерево|код).
 */
export default function CodingResizeHandle({
  value,
  onChange,
  min,
  max,
  unit = 'px',
  containerSelector,
  showDivider = false,
  'aria-label': ariaLabel = 'Изменить ширину панели',
}: CodingResizeHandleProps) {
  const draggingRef = useRef(false);
  const startXRef = useRef(0);
  const startValueRef = useRef(value);
  const containerWidthRef = useRef(0);
  const [hover, setHover] = useState(false);
  const [dragging, setDragging] = useState(false);

  const onMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      draggingRef.current = true;
      setDragging(true);
      startXRef.current = e.clientX;
      startValueRef.current = value;
      const el = e.currentTarget as HTMLElement;
      const root = containerSelector
        ? (el.closest(containerSelector) as HTMLElement | null)
        : el.parentElement?.parentElement || el.parentElement;
      containerWidthRef.current = root?.getBoundingClientRect().width || 0;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
    },
    [containerSelector, value],
  );

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current) return;
      const dx = e.clientX - startXRef.current;
      let next: number;
      if (unit === '%') {
        const w = containerWidthRef.current || 1;
        next = startValueRef.current + (dx / w) * 100;
      } else {
        next = startValueRef.current + dx;
      }
      onChange(Math.min(max, Math.max(min, next)));
    };
    const onUp = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      setDragging(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [max, min, onChange, unit]);

  const accent = dragging || hover;

  return (
    <Box
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      aria-valuenow={Math.round(value)}
      onMouseDown={onMouseDown}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      sx={{
        flexShrink: 0,
        position: 'absolute',
        inset: 0,
        width: '100%',
        cursor: 'col-resize',
        zIndex: 3,
        bgcolor: 'transparent',
        outline: 'none',
        border: 'none',
        boxShadow: 'none',
        ...(showDivider
          ? {
              '&::before': {
                content: '""',
                position: 'absolute',
                top: 0,
                bottom: 0,
                left: '50%',
                width: accent ? 2 : 1,
                transform: 'translateX(-50%)',
                bgcolor: accent ? 'primary.main' : 'divider',
                opacity: accent ? 1 : 0.9,
                pointerEvents: 'none',
              },
            }
          : null),
      }}
    />
  );
}

const CHAT_PCT_KEY = 'astrachat.coding.chatWidthPct';
const TREE_PX_KEY = 'astrachat.coding.treeWidthPx';

function readNumber(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  } catch {
    return fallback;
  }
}

export function useCodingChatWidthPct(defaultPct = 42): [number, (n: number) => void] {
  const [pct, setPct] = useState(() => readNumber(CHAT_PCT_KEY, defaultPct));
  const set = useCallback((n: number) => {
    const v = Math.round(n * 10) / 10;
    setPct(v);
    try {
      localStorage.setItem(CHAT_PCT_KEY, String(v));
    } catch {
      /* ignore */
    }
  }, []);
  return [pct, set];
}

export function useCodingTreeWidthPx(defaultPx = 240): [number, (n: number) => void] {
  const [px, setPx] = useState(() => readNumber(TREE_PX_KEY, defaultPx));
  const set = useCallback((n: number) => {
    const v = Math.round(n);
    setPx(v);
    try {
      localStorage.setItem(TREE_PX_KEY, String(v));
    } catch {
      /* ignore */
    }
  }, []);
  return [px, set];
}
