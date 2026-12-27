import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Collapse,
  Link,
  Typography,
  keyframes,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import {
  Check as CheckIcon,
  ErrorOutline as ErrorIcon,
  ExpandMore as ExpandMoreIcon,
  ExpandLess as ExpandLessIcon,
} from '@mui/icons-material';
import { formatGenerationDuration, useElapsedSeconds } from '../../hooks/useElapsedSeconds';
import type { McpToolCallRecord, McpToolExecution } from '../types';
import { downloadMcpFile } from '../api';
import { buildMcpToolTree, mergeMcpToolCalls } from '../utils/mergeToolCalls';
import { toolStatusLabel } from '../utils/toolLabels';
import ThinkingShimmerText from '../../components/chat/ThinkingShimmerText';
import { DocumentSearchPanel, type DocumentSearchTrace } from '../../components/DocumentSearchPanel';
import { useCodingWorkspaceBrowser } from '../../contexts/CodingWorkspaceBrowserContext';
import {
  resolveWorkspaceForChat,
  resolveWorkspaceForOpen,
  setGlobalDefaultWorkspace,
} from '../../coding/workspaceStorage';

/** Backend шлёт unix-секунды; Date.now() — миллисекунды. */
function toStartedAtMs(startedAt: number | undefined): number | null {
  if (startedAt == null || startedAt <= 0) return null;
  return startedAt < 1e12 ? startedAt * 1000 : startedAt;
}

function formatDurationMs(durationMs: number): string {
  return formatGenerationDuration(Math.max(0, durationMs / 1000));
}

const RESULT_PREVIEW_LIMIT = 10000;

const iconPulse = keyframes`
  0%, 100% { opacity: 0.45; }
  50% { opacity: 1; }
`;

function StatusMark({ running, failed }: { running: boolean; failed?: boolean }) {
  if (failed && !running) {
    return (
      <Box
        aria-hidden
        sx={{
          width: 14,
          height: 14,
          borderRadius: '50%',
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          bgcolor: 'error.main',
          color: '#fff',
        }}
      >
        <ErrorIcon sx={{ fontSize: 10 }} />
      </Box>
    );
  }
  if (running) {
    return (
      <Box
        aria-hidden
        sx={{
          width: 14,
          height: 14,
          borderRadius: '50%',
          flexShrink: 0,
          boxSizing: 'border-box',
          border: '2px solid',
          borderColor: 'success.main',
          animation: `${iconPulse} 1.4s ease-in-out infinite`,
        }}
      />
    );
  }
  return (
    <Box
      aria-hidden
      sx={{
        width: 14,
        height: 14,
        borderRadius: '50%',
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        bgcolor: 'success.main',
        color: '#fff',
      }}
    >
      <CheckIcon sx={{ fontSize: 10 }} />
    </Box>
  );
}

function toolCountPhrase(count: number, running: boolean): string {
  const n = Math.abs(count) % 100;
  const n1 = n % 10;
  const word =
    n > 10 && n < 20
      ? 'инструментов'
      : n1 === 1
        ? 'инструмент'
        : n1 >= 2 && n1 <= 4
          ? 'инструмента'
          : 'инструментов';
  return running ? `Выполняется ${count} ${word}` : `Использовано ${count} ${word}`;
}

interface McpToolCallsPanelProps {
  toolCalls: McpToolCallRecord[];
  serverLabels?: Record<string, string>;
  /** Если true — строим дерево по parent_call_id (субагенты). */
  nested?: boolean;
}

type Execution = McpToolExecution;

function formatJsonBlock(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return JSON.stringify(JSON.parse(trimmed), null, 2);
      } catch {
        return value;
      }
    }
    return value;
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function toolDisplayName(execution: Execution): string {
  return toolStatusLabel(
    {
      tool: execution.tool,
      qualified_name: execution.qualified_name,
      arguments: execution.arguments,
      display_labels: execution.display_labels,
      display_label: execution.display_label,
    },
    execution.status === 'failed'
      ? 'failed'
      : execution.status === 'running'
        ? 'running'
        : 'completed',
  );
}

function summarizeToolNames(executions: Execution[]): string {
  const counts = new Map<string, number>();
  for (const ex of executions) {
    const name = toolDisplayName(ex);
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([name, n]) => (n > 1 ? `${n}× ${name}` : name))
    .join(', ');
}

function McpDownloadLink({ url, label }: { url: string; label?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleDownload = async (event: React.MouseEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await downloadMcpFile(url, label);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось скачать файл');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box>
      <Link
        component="button"
        type="button"
        onClick={handleDownload}
        disabled={busy}
        variant="caption"
        sx={{ wordBreak: 'break-all', textAlign: 'left' }}
      >
        {busy ? 'Скачивание…' : `Скачать: ${label || 'файл'}`}
      </Link>
      {error ? (
        <Typography variant="caption" color="error" sx={{ display: 'block', mt: 0.25 }}>
          {error}
        </Typography>
      ) : null}
    </Box>
  );
}

function CodeBlock({ children, maxHeight = 280 }: { children: string; maxHeight?: number }) {
  if (!children.trim()) {
    return (
      <Typography variant="caption" color="text.secondary" sx={{ fontStyle: 'italic' }}>
        (пусто)
      </Typography>
    );
  }
  return (
    <Box
      component="pre"
      sx={{
        m: 0,
        p: 1.25,
        borderRadius: 1.5,
        bgcolor: (t) =>
          t.palette.mode === 'dark' ? 'rgba(0,0,0,0.28)' : 'rgba(0,0,0,0.04)',
        fontSize: '0.72rem',
        lineHeight: 1.45,
        fontFamily: 'Consolas, Monaco, "Courier New", monospace',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        maxHeight,
        overflow: 'auto',
      }}
    >
      {children}
    </Box>
  );
}

function ArgsKeyValue({
  args,
  onOpenPath,
}: {
  args: Record<string, unknown>;
  onOpenPath?: (path: string) => void;
}) {
  const entries = Object.entries(args);
  if (!entries.length) {
    return (
      <Typography variant="caption" color="text.secondary" sx={{ fontStyle: 'italic' }}>
        (без аргументов)
      </Typography>
    );
  }
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.35, px: 0.5 }}>
      {entries.map(([key, value]) => {
        const isPathKey = key === 'path' || key === 'file' || key === 'filename';
        let text = '';
        try {
          text =
            typeof value === 'object' && value !== null
              ? JSON.stringify(value)
              : String(value ?? '');
        } catch {
          text = String(value);
        }
        const clickable = Boolean(onOpenPath && isPathKey && text.trim());
        return (
          <Box key={key} sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
            <Typography
              variant="caption"
              sx={{
                fontWeight: 600,
                color: 'text.secondary',
                flexShrink: 0,
                minWidth: 72,
              }}
            >
              {key}
            </Typography>
            {clickable ? (
              <Link
                component="button"
                type="button"
                variant="caption"
                underline="hover"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenPath?.(text.trim());
                }}
                sx={{
                  textAlign: 'left',
                  wordBreak: 'break-word',
                  lineHeight: 1.45,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                }}
              >
                {text}
              </Link>
            ) : (
              <Typography
                variant="caption"
                sx={{ color: 'text.primary', wordBreak: 'break-word', lineHeight: 1.45 }}
              >
                {text}
              </Typography>
            )}
          </Box>
        );
      })}
    </Box>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <Typography
      variant="caption"
      sx={{
        display: 'block',
        mb: 0.75,
        px: 0.5,
        fontSize: '0.62rem',
        fontWeight: 600,
        letterSpacing: '0.08em',
        textTransform: 'uppercase',
        color: 'text.disabled',
      }}
    >
      {children}
    </Typography>
  );
}

function McpToolCallRow({
  execution,
  serverLabel,
  serverLabels,
}: {
  execution: Execution;
  serverLabel: string;
  serverLabels?: Record<string, string>;
}) {
  const theme = useTheme();
  const isDarkMode = theme.palette.mode === 'dark';
  const isRunning =
    execution.status === 'running' ||
    Boolean(execution.children?.some((c) => c.status === 'running'));
  const isFailed = execution.status === 'failed';
  const isDone = execution.status === 'completed' || isFailed;
  const childExecutions = execution.children || [];
  const userTouched = useRef(false);
  const [open, setOpen] = useState(isFailed);
  const [expandedResult, setExpandedResult] = useState(false);
  const name = toolDisplayName(execution);

  const toggle = () => {
    userTouched.current = true;
    setOpen((v) => !v);
  };

  useEffect(() => {
    if (isFailed && !userTouched.current) setOpen(true);
  }, [isFailed]);

  const argsObj =
    execution.arguments &&
    typeof execution.arguments === 'object' &&
    !Array.isArray(execution.arguments)
      ? execution.arguments
      : null;

  const { openBrowser, workspacePath } = useCodingWorkspaceBrowser();
  const codingPath =
    execution.server_id === 'coding' && argsObj && typeof argsObj.path === 'string'
      ? String(argsObj.path).trim()
      : '';
  const handleOpenCodingPath = (path: string) => {
    if (!path) return;
    const hint =
      (typeof execution.workspace === 'string' && execution.workspace.trim()) ||
      (argsObj && typeof argsObj.workspace === 'string' ? String(argsObj.workspace).trim() : '') ||
      workspacePath ||
      resolveWorkspaceForChat(undefined) ||
      null;
    void (async () => {
      const ws = await resolveWorkspaceForOpen(undefined, hint);
      if (!ws) {
        console.warn('Coding Open: workspace не найден. Задайте путь в Инструменты → Coding.');
        return;
      }
      openBrowser(ws, path);
    })();
  };

  const resultRaw = execution.result ?? execution.result_preview ?? execution.error ?? '';
  const resultText = formatJsonBlock(resultRaw);
  const resultTruncated =
    !expandedResult && typeof resultRaw === 'string' && resultRaw.length > RESULT_PREVIEW_LIMIT
      ? resultRaw.slice(0, RESULT_PREVIEW_LIMIT)
      : null;

  const liveSec = useElapsedSeconds(toStartedAtMs(execution.started_at), isRunning);
  const durationLabel =
    isRunning && liveSec != null
      ? formatGenerationDuration(liveSec)
      : execution.duration_ms != null
        ? formatDurationMs(execution.duration_ms)
        : null;

  const showServer =
    Boolean(serverLabel) && serverLabel !== execution.server_id && serverLabel !== execution.tool;

  return (
    <Box
      data-testid="tool-plan-node"
      data-status={isRunning ? 'running' : isFailed ? 'failed' : 'done'}
      sx={{ width: '100%' }}
    >
      <Box
        role="button"
        tabIndex={0}
        aria-expanded={open}
        aria-label={open ? 'Свернуть' : 'Развернуть'}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggle();
          }
        }}
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 0.75,
          width: 'fit-content',
          maxWidth: '100%',
          cursor: 'pointer',
          userSelect: 'none',
          color: isDone && !isRunning ? 'text.secondary' : 'text.primary',
          py: 0.4,
          '&:hover': { color: 'text.primary' },
        }}
      >
        <StatusMark running={isRunning} failed={isFailed} />
        {isRunning ? (
          <ThinkingShimmerText
            isDarkMode={isDarkMode}
            fontSize="0.84rem"
            fontWeight={600}
            sx={{ minWidth: 0, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis' }}
          >
            {`${name}…`}
          </ThinkingShimmerText>
        ) : (
          <Typography
            variant="body2"
            sx={{
              minWidth: 0,
              fontSize: '0.84rem',
              fontWeight: 600,
              lineHeight: 1.35,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {name}
          </Typography>
        )}
        {durationLabel ? (
          <Typography
            variant="caption"
            sx={{ flexShrink: 0, opacity: 0.65, fontVariantNumeric: 'tabular-nums' }}
          >
            {durationLabel}
          </Typography>
        ) : null}
        {showServer ? (
          <Typography variant="caption" color="text.disabled" sx={{ flexShrink: 0 }}>
            {serverLabel}
          </Typography>
        ) : null}
        {isFailed ? (
          <ErrorIcon sx={{ fontSize: 15, color: 'error.main', flexShrink: 0 }} />
        ) : null}

        {open ? (
          <ExpandLessIcon sx={{ fontSize: 16, flexShrink: 0, opacity: 0.7 }} />
        ) : (
          <ExpandMoreIcon sx={{ fontSize: 16, flexShrink: 0, opacity: 0.7 }} />
        )}
      </Box>

      <Collapse in={open} timeout={220}>
        <Box
          sx={{
            mt: 0.75,
            mb: 0.5,
            p: 1.5,
            borderRadius: 2,
            border: '1px solid',
            borderColor: isFailed ? 'error.light' : 'divider',
            bgcolor: (t) =>
              t.palette.mode === 'dark' ? 'rgba(255,255,255,0.02)' : 'rgba(0,0,0,0.015)',
            display: 'flex',
            flexDirection: 'column',
            gap: 1.5,
          }}
        >
          {execution.document_search &&
          (execution.document_search.hits?.length ||
            execution.document_search.sourceFiles?.length) ? (
            <DocumentSearchPanel trace={execution.document_search as DocumentSearchTrace} />
          ) : null}

          <Box>
            <SectionLabel>Input</SectionLabel>
            {serverLabel ? (
              <Typography
                variant="caption"
                color="text.disabled"
                sx={{ display: 'block', mb: 0.75, px: 0.5 }}
              >
                → {serverLabel}
              </Typography>
            ) : null}
            {codingPath ? (
              <Box sx={{ px: 0.5, mb: 0.5 }}>
                <Link
                  component="button"
                  type="button"
                  variant="caption"
                  underline="hover"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleOpenCodingPath(codingPath);
                  }}
                  sx={{
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                  }}
                >
                  Open {codingPath}
                </Link>
              </Box>
            ) : null}
            {argsObj ? (
              <ArgsKeyValue
                args={argsObj}
                onOpenPath={execution.server_id === 'coding' ? handleOpenCodingPath : undefined}
              />
            ) : (
              <CodeBlock>{formatJsonBlock(execution.arguments ?? {})}</CodeBlock>
            )}
          </Box>

          {isDone ? (
            <Box>
              <SectionLabel>{isFailed ? 'Error' : 'Output'}</SectionLabel>
              {resultTruncated != null ? (
                <>
                  <CodeBlock maxHeight={360}>{resultTruncated}</CodeBlock>
                  <Typography
                    component="button"
                    variant="caption"
                    onClick={(e) => {
                      e.stopPropagation();
                      setExpandedResult(true);
                    }}
                    sx={{
                      mt: 0.75,
                      border: 'none',
                      background: 'transparent',
                      cursor: 'pointer',
                      color: 'text.secondary',
                      p: 0,
                      '&:hover': { color: 'text.primary' },
                    }}
                  >
                    Показать всё ({resultRaw.length.toLocaleString('ru-RU')} символов)
                  </Typography>
                </>
              ) : (
                <CodeBlock>{resultText}</CodeBlock>
              )}
            </Box>
          ) : null}

          {execution.download_urls?.length ? (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.35 }}>
              {execution.download_urls.map((file) => (
                <McpDownloadLink
                  key={`${file.url}-${file.label || 'file'}`}
                  url={file.url}
                  label={file.label}
                />
              ))}
            </Box>
          ) : null}

          {childExecutions.length > 0 ? (
            <Box>
              <SectionLabel>Вложено</SectionLabel>
              <ToolPlanThread executions={childExecutions} serverLabels={serverLabels} />
            </Box>
          ) : null}
        </Box>
      </Collapse>
    </Box>
  );
}

function extractWorkspaceHint(ex: McpToolExecution): string | null {
  if (typeof ex.workspace === 'string' && ex.workspace.trim()) return ex.workspace.trim();
  if (ex.server_id === 'coding' && ex.tool === 'get_workspace') {
    const raw = String(ex.result || ex.result_preview || '').trim();
    const first = raw.split(/\r?\n/)[0]?.trim() || '';
    if (first.startsWith('/') || /^[A-Za-z]:[\\/]/.test(first)) return first;
  }
  return null;
}

function executionIsLive(execution: Execution): boolean {
  return execution.status === 'running' || Boolean(execution.children?.some((child) => executionIsLive(child)));
}

function executionIsFailed(execution: Execution): boolean {
  return execution.status === 'failed' || Boolean(execution.children?.some((child) => executionIsFailed(child)));
}

/** Как группа инструментов в LibreChat: несколько вызовов живут списком и сворачиваются, когда все завершились. */
function ToolPlanThread({
  executions,
  serverLabels,
}: {
  executions: Execution[];
  serverLabels?: Record<string, string>;
}) {
  const theme = useTheme();
  const isDarkMode = theme.palette.mode === 'dark';
  const live = executions.some((execution) => executionIsLive(execution));
  const failed = executions.some((execution) => executionIsFailed(execution));
  const grouped = executions.length >= 2;
  const userTouched = useRef(false);
  const [open, setOpen] = useState(live || failed || !grouped);
  const summary = summarizeToolNames(executions);
  const title = toolCountPhrase(executions.length, live);

  useEffect(() => {
    if (!grouped || userTouched.current) return;
    setOpen(live || failed);
  }, [grouped, live, failed]);

  const toggle = () => {
    userTouched.current = true;
    setOpen((value) => !value);
  };

  const rows = (
    <Box sx={{ display: 'flex', flexDirection: 'column', pl: grouped ? 2 : 0 }}>
      {executions.map((execution) => (
        <McpToolCallRow
          key={execution.call_id}
          execution={execution}
          serverLabel={serverLabels?.[execution.server_id] || execution.server_id}
          serverLabels={serverLabels}
        />
      ))}
    </Box>
  );

  if (!grouped) {
    return (
      <Box data-testid="tool-plan" aria-label={`План: ${summary}`} sx={{ my: 0.25 }}>
        {rows}
      </Box>
    );
  }

  return (
    <Box data-testid="tool-plan" aria-label={`План: ${summary}`} sx={{ my: 0.25 }}>
      <Box
        role="button"
        tabIndex={0}
        aria-expanded={open}
        aria-label={title}
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            toggle();
          }
        }}
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 0.75,
          width: 'fit-content',
          maxWidth: '100%',
          py: 0.4,
          cursor: 'pointer',
          userSelect: 'none',
          color: 'text.secondary',
          '&:hover': { color: 'text.primary' },
        }}
      >
        <StatusMark running={live} failed={failed} />
        {live ? (
          <ThinkingShimmerText isDarkMode={isDarkMode} fontSize="0.84rem" fontWeight={600}>
            {title}
          </ThinkingShimmerText>
        ) : (
          <Typography variant="body2" sx={{ fontSize: '0.84rem', fontWeight: 600, lineHeight: 1.35 }}>
            {title}
          </Typography>
        )}
        {open ? (
          <ExpandLessIcon sx={{ fontSize: 16, flexShrink: 0, opacity: 0.7 }} />
        ) : (
          <ExpandMoreIcon sx={{ fontSize: 16, flexShrink: 0, opacity: 0.7 }} />
        )}
      </Box>
      <Collapse in={open} timeout={220}>
        {rows}
      </Collapse>
    </Box>
  );
}

export default function McpToolCallsPanel({
  toolCalls,
  serverLabels,
  nested = true,
}: McpToolCallsPanelProps) {
  const executions = useMemo(
    () => (nested ? buildMcpToolTree(toolCalls) : mergeMcpToolCalls(toolCalls)),
    [toolCalls, nested],
  );

  useEffect(() => {
    for (const ex of executions) {
      const hint = extractWorkspaceHint(ex);
      if (hint) {
        setGlobalDefaultWorkspace(hint);
        break;
      }
    }
  }, [executions]);

  if (!executions.length) return null;

  return (
    <Box sx={{ mt: 1, mb: 0.5 }}>
      <ToolPlanThread executions={executions} serverLabels={serverLabels} />
    </Box>
  );
}
