import React, { useMemo } from 'react';
import { Box, CircularProgress, Typography } from '@mui/material';
import { formatGenerationDuration, useElapsedSeconds } from '../../hooks/useElapsedSeconds';
import type { McpToolCallRecord } from '../types';
import { mergeMcpToolCalls } from '../utils/mergeToolCalls';
import { toolStatusLabel } from '../utils/toolLabels';

interface McpLiveToolsIndicatorProps {
  tools: McpToolCallRecord[];
}

/**
 * Live-pill над инпутом (как в Cursor): «Клик по странице 3s».
 * Показывает последний активный tool + таймер.
 */
export default function McpLiveToolsIndicator({ tools }: McpLiveToolsIndicatorProps) {
  const runningList = useMemo(
    () => mergeMcpToolCalls(tools).filter((x) => x.status === 'running'),
    [tools],
  );
  const running = runningList.length ? runningList[runningList.length - 1] : null;

  const startedAtMs = useMemo(() => {
    if (!running?.started_at) return null;
    const ts = running.started_at;
    return ts > 1e12 ? ts : Math.round(ts * 1000);
  }, [running?.started_at]);

  const liveSec = useElapsedSeconds(startedAtMs, Boolean(running));

  if (!running) return null;

  const label = toolStatusLabel(
    {
      tool: running.tool,
      qualified_name: running.qualified_name,
      arguments: running.arguments,
      display_labels: running.display_labels,
      display_label: running.display_label,
    },
    'running',
  );
  const extra = runningList.length > 1 ? ` (+${runningList.length - 1})` : '';
  const timer =
    liveSec != null && liveSec >= 0 ? formatGenerationDuration(liveSec) : null;

  return (
    <Box
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 0.75,
        mb: 1,
        px: 1.25,
        py: 0.5,
        borderRadius: 999,
        bgcolor: (t) =>
          t.palette.mode === 'dark' ? 'rgba(46, 160, 120, 0.18)' : 'rgba(46, 160, 120, 0.12)',
        border: (t) =>
          `1px solid ${
            t.palette.mode === 'dark' ? 'rgba(46, 160, 120, 0.35)' : 'rgba(46, 160, 120, 0.28)'
          }`,
        maxWidth: '100%',
      }}
    >
      <CircularProgress size={12} thickness={5} sx={{ color: 'success.main', flexShrink: 0 }} />
      <Typography
        variant="caption"
        sx={{
          fontWeight: 600,
          fontSize: '0.75rem',
          color: 'success.dark',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {label}
        {extra}
        {timer ? `\u00A0${timer}` : ''}
      </Typography>
    </Box>
  );
}
