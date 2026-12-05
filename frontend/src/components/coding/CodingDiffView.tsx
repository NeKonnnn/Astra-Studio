import React, { useMemo } from 'react';
import { Box, Typography } from '@mui/material';

type CodingDiffViewProps = {
  diff?: string | null;
  oldContent?: string | null;
  newContent?: string | null;
  isDarkMode?: boolean;
  maxHeight?: number | string;
};

type DiffLine = { type: 'ctx' | 'add' | 'del' | 'meta'; text: string };

function parseUnified(diff: string): DiffLine[] {
  return diff.split(/\r?\n/).map((line) => {
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@') || line.startsWith('diff ')) {
      return { type: 'meta', text: line };
    }
    if (line.startsWith('+')) return { type: 'add', text: line };
    if (line.startsWith('-')) return { type: 'del', text: line };
    return { type: 'ctx', text: line };
  });
}

/** Side-by-side-ish hunk viewer for staged/pending diffs. */
export default function CodingDiffView({
  diff,
  oldContent,
  newContent,
  isDarkMode = false,
  maxHeight = 220,
}: CodingDiffViewProps) {
  const lines = useMemo(() => {
    if (diff && diff.trim()) return parseUnified(diff);
    // fallback synthetic unified from contents
    if (oldContent != null || newContent != null) {
      const a = String(oldContent || '').split(/\r?\n/);
      const b = String(newContent || '').split(/\r?\n/);
      const out: DiffLine[] = [{ type: 'meta', text: '@@ synthetic @@' }];
      const max = Math.max(a.length, b.length);
      for (let i = 0; i < max; i++) {
        const L = a[i];
        const R = b[i];
        if (L === R) {
          if (L != null) out.push({ type: 'ctx', text: ` ${L}` });
        } else {
          if (L != null) out.push({ type: 'del', text: `-${L}` });
          if (R != null) out.push({ type: 'add', text: `+${R}` });
        }
      }
      return out;
    }
    return [];
  }, [diff, oldContent, newContent]);

  if (!lines.length) {
    return (
      <Typography variant="caption" color="text.secondary">
        Нет diff
      </Typography>
    );
  }

  const bg = {
    add: isDarkMode ? 'rgba(76,175,80,0.18)' : 'rgba(76,175,80,0.12)',
    del: isDarkMode ? 'rgba(244,67,54,0.18)' : 'rgba(244,67,54,0.12)',
    meta: isDarkMode ? 'rgba(33,150,243,0.12)' : 'rgba(33,150,243,0.08)',
    ctx: 'transparent',
  } as const;
  const color = {
    add: isDarkMode ? '#a5d6a7' : '#1b5e20',
    del: isDarkMode ? '#ef9a9a' : '#b71c1c',
    meta: isDarkMode ? '#90caf9' : '#0d47a1',
    ctx: isDarkMode ? 'rgba(255,255,255,0.75)' : 'rgba(0,0,0,0.75)',
  } as const;

  return (
    <Box
      sx={{
        maxHeight,
        overflow: 'auto',
        borderRadius: 1,
        border: '1px solid',
        borderColor: 'divider',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 11,
        lineHeight: 1.45,
      }}
    >
      {lines.map((line, idx) => (
        <Box
          key={idx}
          sx={{
            px: 1,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            bgcolor: bg[line.type],
            color: color[line.type],
          }}
        >
          {line.text || ' '}
        </Box>
      ))}
    </Box>
  );
}
