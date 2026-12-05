import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Typography } from '@mui/material';
import Editor from '@monaco-editor/react';
import { readCodingFs, writeCodingFs } from '../../coding/api';
import CodingDiffView from './CodingDiffView';

type CodingFilePreviewProps = {
  workspace: string;
  path: string | null;
  refreshToken?: number;
  isDarkMode?: boolean;
  pendingContent?: string | null;
  pendingDiff?: string | null;
  pendingOldContent?: string | null;
  /** Контент сразу после auto-apply write (пока FS refresh догоняет). */
  liveContent?: string | null;
  /** Родитель уже рисует имя файла — не дублировать шапку. */
  hidePathHeader?: boolean;
  onSaved?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
};

function languageFromPath(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    py: 'python',
    md: 'markdown',
    json: 'json',
    yml: 'yaml',
    yaml: 'yaml',
    html: 'html',
    css: 'css',
    scss: 'scss',
    sh: 'shell',
    bash: 'shell',
    rs: 'rust',
    go: 'go',
    java: 'java',
    c: 'c',
    cpp: 'cpp',
    h: 'c',
    sql: 'sql',
    toml: 'toml',
    xml: 'xml',
    txt: 'plaintext',
  };
  return map[ext] || 'plaintext';
}

export default function CodingFilePreview({
  workspace,
  path,
  refreshToken = 0,
  isDarkMode = false,
  pendingContent = null,
  pendingDiff = null,
  pendingOldContent = null,
  liveContent = null,
  hidePathHeader = false,
  onSaved,
  onDirtyChange,
}: CodingFilePreviewProps) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [diskContent, setDiskContent] = useState('');
  const [draft, setDraft] = useState('');
  const muted = isDarkMode ? 'rgba(255,255,255,0.55)' : 'rgba(0,0,0,0.5)';
  const hasPending = pendingContent != null || Boolean(pendingDiff);
  const hasLive = !hasPending && liveContent != null;
  const dirty = !hasPending && !hasLive && draft !== diskContent;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    if (!path) {
      setDiskContent('');
      setDraft('');
      setError(null);
      return;
    }
    if (hasPending) {
      // Staged agent change: editor показывает новый контент, diff — отдельно.
      const next = pendingContent != null ? pendingContent : '';
      setDiskContent(next);
      setDraft(next);
      setError(null);
      setLoading(false);
      return;
    }
    if (hasLive) {
      const next = liveContent ?? '';
      setDiskContent(next);
      setDraft(next);
      setError(null);
      setLoading(false);
      // Параллельно подтягиваем диск, чтобы live не «залип».
    }
    let cancelled = false;
    if (!hasLive) {
      setLoading(true);
    }
    setError(null);
    void readCodingFs(workspace, path)
      .then((res) => {
        if (cancelled) return;
        if (!res.ok) {
          // Если уже показали live — не затираем ошибкой «файла ещё нет».
          if (hasLive) return;
          setError(res.error || 'Не удалось прочитать файл');
          setDiskContent('');
          setDraft('');
          return;
        }
        const text = res.content || '';
        setDiskContent(text);
        setDraft(text);
      })
      .catch((e) => {
        if (!cancelled && !hasLive) setError(e?.message || String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspace, path, refreshToken, pendingContent, hasPending, liveContent, hasLive]);

  const language = useMemo(() => (path ? languageFromPath(path) : 'plaintext'), [path]);

  const handleSave = async () => {
    if (!path || hasPending || !dirty) return;
    setSaving(true);
    setError(null);
    try {
      const res = await writeCodingFs(workspace, path, draft);
      if (!res.ok) {
        setError(res.error || 'Не удалось сохранить');
        return;
      }
      setDiskContent(draft);
      onSaved?.();
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setSaving(false);
    }
  };

  if (!path) {
    return (
      <Box sx={{ p: 2 }}>
        <Typography variant="body2" sx={{ color: muted }}>
          Выберите файл в дереве или кликните путь в tool card.
        </Typography>
      </Box>
    );
  }

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {!hidePathHeader ? (
        <Box
          sx={{
            px: 1.25,
            py: 0.6,
            borderBottom: '1px solid',
            borderColor: 'divider',
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            gap: 1,
          }}
        >
          <Typography
            variant="caption"
            sx={{
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              fontWeight: 600,
              display: 'block',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              flex: 1,
              minWidth: 0,
            }}
          >
            {path}
            {hasPending ? '  · staged' : dirty ? '  · изменено' : ''}
          </Typography>
          {!hasPending ? (
            <Button
              size="small"
              variant="contained"
              disabled={!dirty || saving}
              onClick={() => void handleSave()}
              sx={{ textTransform: 'none', minWidth: 64 }}
            >
              {saving ? '…' : 'Save'}
            </Button>
          ) : null}
        </Box>
      ) : null}

      {hasPending ? (
        <Box
          sx={{
            flexShrink: 0,
            maxHeight: '42%',
            minHeight: 120,
            overflow: 'auto',
            px: 1,
            py: 0.75,
            borderBottom: '1px solid',
            borderColor: 'divider',
          }}
        >
          <Typography variant="caption" sx={{ color: muted, display: 'block', mb: 0.5 }}>
            Diff · зелёный = добавлено, красный = удалено
          </Typography>
          <CodingDiffView
            diff={pendingDiff}
            oldContent={pendingOldContent}
            newContent={pendingContent}
            isDarkMode={isDarkMode}
            maxHeight={280}
          />
        </Box>
      ) : null}

      {hidePathHeader && !hasPending ? (
        <Box
          sx={{
            flexShrink: 0,
            px: 1.25,
            py: 0.5,
            borderBottom: '1px solid',
            borderColor: 'divider',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: 1,
            minHeight: 36,
          }}
        >
          {dirty ? (
            <Typography variant="caption" sx={{ color: 'warning.main', mr: 'auto' }}>
              Несохранённые изменения
            </Typography>
          ) : (
            <Box sx={{ mr: 'auto' }} />
          )}
          <Button
            size="small"
            variant="contained"
            disabled={!dirty || saving}
            onClick={() => void handleSave()}
            sx={{ textTransform: 'none' }}
          >
            {saving ? 'Сохранение…' : 'Save'}
          </Button>
        </Box>
      ) : null}

      <Box sx={{ flex: 1, minHeight: 0, position: 'relative' }}>
        {loading ? (
          <Box sx={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}>
            <CircularProgress size={22} />
          </Box>
        ) : error ? (
          <Alert severity="error" sx={{ m: 1 }}>
            {error}
          </Alert>
        ) : (
          <Editor
            height="100%"
            language={language}
            theme={isDarkMode ? 'vs-dark' : 'light'}
            value={draft}
            onChange={(v) => {
              if (hasPending) return;
              setDraft(v ?? '');
            }}
            options={{
              readOnly: hasPending,
              minimap: { enabled: false },
              fontSize: 12.5,
              wordWrap: 'on',
              scrollBeyondLastLine: false,
              lineNumbers: 'on',
              renderLineHighlight: 'line',
              automaticLayout: true,
            }}
          />
        )}
      </Box>
    </Box>
  );
}
