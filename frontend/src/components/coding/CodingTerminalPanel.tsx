import React, { useRef, useState } from 'react';
import { Box, IconButton, TextField, Typography } from '@mui/material';
import { PlayArrow as RunIcon } from '@mui/icons-material';
import { execCodingCommand } from '../../coding/api';

type CodingTerminalPanelProps = {
  workspace: string;
  isDarkMode?: boolean;
};

type HistLine = { kind: 'in' | 'out' | 'err'; text: string };

export default function CodingTerminalPanel({ workspace, isDarkMode = false }: CodingTerminalPanelProps) {
  const [cmd, setCmd] = useState('');
  const [busy, setBusy] = useState(false);
  const [lines, setLines] = useState<HistLine[]>([]);
  const endRef = useRef<HTMLDivElement | null>(null);

  const run = async () => {
    const command = cmd.trim();
    if (!command || busy) return;
    setBusy(true);
    setLines((prev) => [...prev, { kind: 'in', text: `$ ${command}` }]);
    setCmd('');
    try {
      const res = await execCodingCommand(workspace, command);
      const out = res.output || res.error || '';
      setLines((prev) => [
        ...prev,
        {
          kind: res.ok ? 'out' : 'err',
          text: out || `(exit ${res.exit_code ?? '?'})`,
        },
      ]);
    } catch (e: any) {
      setLines((prev) => [...prev, { kind: 'err', text: e?.message || String(e) }]);
    } finally {
      setBusy(false);
      setTimeout(() => endRef.current?.scrollIntoView({ behavior: 'smooth' }), 30);
    }
  };

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <Box
        sx={{
          flex: 1,
          minHeight: 0,
          overflow: 'auto',
          px: 1,
          py: 0.75,
          bgcolor: isDarkMode ? '#0d1117' : '#f6f8fa',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          fontSize: 12,
        }}
      >
        {lines.length === 0 ? (
          <Typography variant="caption" color="text.secondary">
            Terminal: команды выполняются в workspace на сервере.
          </Typography>
        ) : (
          lines.map((line, i) => (
            <Box
              key={i}
              sx={{
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                color:
                  line.kind === 'in'
                    ? isDarkMode
                      ? '#79c0ff'
                      : '#0969da'
                    : line.kind === 'err'
                      ? isDarkMode
                        ? '#ff7b72'
                        : '#cf222e'
                      : isDarkMode
                        ? '#c9d1d9'
                        : '#24292f',
                mb: 0.5,
              }}
            >
              {line.text}
            </Box>
          ))
        )}
        <div ref={endRef} />
      </Box>
      <Box sx={{ display: 'flex', gap: 0.5, p: 1, borderTop: '1px solid', borderColor: 'divider' }}>
        <TextField
          size="small"
          fullWidth
          value={cmd}
          disabled={busy}
          placeholder="git status"
          onChange={(e) => setCmd(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void run();
            }
          }}
          inputProps={{
            style: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 12 },
          }}
        />
        <IconButton color="primary" disabled={busy || !cmd.trim()} onClick={() => void run()} aria-label="Run">
          <RunIcon />
        </IconButton>
      </Box>
    </Box>
  );
}
