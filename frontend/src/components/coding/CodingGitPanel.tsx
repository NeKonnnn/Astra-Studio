import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  Typography,
} from '@mui/material';
import {
  cloneCodingGitHubRepo,
  commitCodingGit,
  connectCodingGitHub,
  disconnectCodingGitHub,
  fetchCodingGitDiff,
  fetchCodingGitHubStatus,
  fetchCodingGitStatus,
  pullCodingGit,
  pushCodingGit,
  type CodingGitHubStatus,
  type CodingGitStatus,
} from '../../coding/api';
import CodingDiffView from './CodingDiffView';

type CodingGitPanelProps = {
  workspace: string;
  refreshToken?: number;
  onCommitted?: () => void;
  onWorkspaceChange?: (path: string) => void;
  isDarkMode?: boolean;
};

export default function CodingGitPanel({
  workspace,
  refreshToken = 0,
  onCommitted,
  onWorkspaceChange,
  isDarkMode = false,
}: CodingGitPanelProps) {
  const [status, setStatus] = useState<CodingGitStatus | null>(null);
  const [gh, setGh] = useState<CodingGitHubStatus | null>(null);
  const [diff, setDiff] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const [connectOpen, setConnectOpen] = useState(false);
  const [token, setToken] = useState('');
  const [username, setUsername] = useState('');

  const [cloneOpen, setCloneOpen] = useState(false);
  const [repoUrl, setRepoUrl] = useState('');
  const [targetDir, setTargetDir] = useState('');

  const reload = useCallback(async () => {
    setError(null);
    try {
      const [st, d, ghSt] = await Promise.all([
        fetchCodingGitStatus(workspace),
        fetchCodingGitDiff(workspace).catch(() => ({ ok: true, diff: '' })),
        fetchCodingGitHubStatus().catch(() => ({ ok: true, connected: false })),
      ]);
      setStatus(st);
      setDiff(d.diff || '');
      setGh(ghSt);
      if (!st.ok) setError(st.error || 'git status failed');
    } catch (e: any) {
      setError(e?.message || String(e));
    }
  }, [workspace]);

  useEffect(() => {
    void reload();
  }, [reload, refreshToken]);

  useEffect(() => {
    if (!targetDir && workspace) {
      setTargetDir(`${workspace.replace(/[\\/]+$/, '')}_clone`);
    }
  }, [workspace, targetDir]);

  const onCommit = async () => {
    if (!message.trim() || busy) return;
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const res = await commitCodingGit(workspace, message.trim(), true);
      if (!res.ok) {
        setError(res.error || 'commit failed');
      } else {
        setMessage('');
        setInfo(res.output || 'Committed');
        await reload();
        onCommitted?.();
      }
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const onConnect = async () => {
    if (!token.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await connectCodingGitHub(token.trim(), username.trim());
      if (!res.ok) {
        setError(res.error || 'connect failed');
      } else {
        setGh(res);
        setConnectOpen(false);
        setToken('');
        setInfo(`GitHub подключён: ${res.username || res.token_masked || 'ok'}`);
      }
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const onDisconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await disconnectCodingGitHub();
      setGh(res);
      setInfo('GitHub отключён');
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const onPull = async () => {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const res = await pullCodingGit(workspace);
      if (!res.ok) setError(res.error || 'pull failed');
      else {
        setInfo(res.output || 'Pulled');
        await reload();
        onCommitted?.();
      }
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const onPush = async () => {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const res = await pushCodingGit(workspace);
      if (!res.ok) setError(res.error || 'push failed');
      else setInfo(res.output || `Pushed ${res.branch || ''}`.trim());
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const onClone = async () => {
    if (!repoUrl.trim() || !targetDir.trim() || busy) return;
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const res = await cloneCodingGitHubRepo(repoUrl.trim(), targetDir.trim());
      if (!res.ok) {
        setError(res.error || 'clone failed');
      } else {
        setCloneOpen(false);
        setInfo(`Cloned → ${res.workspace}`);
        if (res.workspace) onWorkspaceChange?.(res.workspace);
        await reload();
      }
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const ghConnected = Boolean(gh?.connected);

  return (
    <Box sx={{ p: 1.25, display: 'flex', flexDirection: 'column', gap: 1, height: '100%', minHeight: 0, overflow: 'auto' }}>
      {error ? (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      ) : null}
      {info ? (
        <Alert severity="success" onClose={() => setInfo(null)}>
          {info}
        </Alert>
      ) : null}

      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
        {ghConnected ? (
          <>
            <Typography variant="caption" color="text.secondary">
              GitHub: {gh?.username || gh?.token_masked || 'connected'}
            </Typography>
            <Button size="small" variant="outlined" onClick={() => void onDisconnect()} disabled={busy}>
              Disconnect
            </Button>
          </>
        ) : (
          <Button size="small" variant="contained" onClick={() => setConnectOpen(true)} disabled={busy}>
            Connect GitHub
          </Button>
        )}
        <Button
          size="small"
          variant="outlined"
          onClick={() => setCloneOpen(true)}
          disabled={busy || !ghConnected}
        >
          Clone repo
        </Button>
      </Box>

      {status && status.ok && status.is_repo === false ? (
        <Typography variant="body2" color="text.secondary">
          Это не git-репозиторий. Можно склонировать проект с GitHub кнопкой выше.
        </Typography>
      ) : (
        <>
          <Typography variant="caption" sx={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' }}>
            {status?.branch || '…'} · dirty {status?.dirty_count ?? '—'}
            {status?.remote ? ` · ${status.remote}` : ''}
          </Typography>
          {status?.dirty_paths?.length ? (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.25 }}>
              {status.dirty_paths.map((p) => (
                <Typography
                  key={p}
                  variant="caption"
                  sx={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' }}
                >
                  {p}
                </Typography>
              ))}
            </Box>
          ) : (
            <Typography variant="caption" color="text.secondary">
              Working tree clean
            </Typography>
          )}
          <CodingDiffView diff={diff} isDarkMode={isDarkMode} />
          <TextField
            size="small"
            fullWidth
            multiline
            minRows={2}
            maxRows={4}
            placeholder="Commit message"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            disabled={busy}
          />
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
            <Button size="small" variant="outlined" onClick={() => void reload()} disabled={busy}>
              Refresh
            </Button>
            <Button
              size="small"
              variant="contained"
              disabled={busy || !message.trim() || !(status?.dirty_count)}
              onClick={() => void onCommit()}
            >
              Commit all
            </Button>
            <Button size="small" variant="outlined" disabled={busy || !ghConnected} onClick={() => void onPull()}>
              Pull
            </Button>
            <Button size="small" variant="outlined" disabled={busy || !ghConnected} onClick={() => void onPush()}>
              Push
            </Button>
          </Box>
        </>
      )}

      <Dialog open={connectOpen} onClose={() => !busy && setConnectOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>Подключить GitHub</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, pt: 1 }}>
          <Typography variant="body2" color="text.secondary">
            Создайте Personal Access Token на GitHub (Settings → Developer settings → Fine-grained или classic)
            с правами <code>repo</code> / Contents+Metadata. Токен хранится зашифрованным на сервере.
          </Typography>
          <TextField
            label="Username (опционально)"
            size="small"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            disabled={busy}
          />
          <TextField
            label="Personal Access Token"
            size="small"
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            disabled={busy}
            autoFocus
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConnectOpen(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="contained" onClick={() => void onConnect()} disabled={busy || token.trim().length < 8}>
            Connect
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={cloneOpen} onClose={() => !busy && setCloneOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>Clone с GitHub</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, pt: 1 }}>
          <TextField
            label="Репозиторий"
            size="small"
            placeholder="owner/repo или https://github.com/owner/repo"
            value={repoUrl}
            onChange={(e) => setRepoUrl(e.target.value)}
            disabled={busy}
            autoFocus
          />
          <TextField
            label="Папка назначения (absolute)"
            size="small"
            value={targetDir}
            onChange={(e) => setTargetDir(e.target.value)}
            disabled={busy}
            helperText="Должна быть внутри allowed_roots coding agent"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCloneOpen(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={() => void onClone()}
            disabled={busy || !repoUrl.trim() || !targetDir.trim()}
          >
            Clone
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
