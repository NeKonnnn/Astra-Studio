import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  IconButton,
  Tab,
  Tabs,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  Close as CloseIcon,
  Check as CheckIcon,
  CloseFullscreen as CollapseIcon,
  FolderOpen as FolderOpenIcon,
} from '@mui/icons-material';
import { useTheme } from '@mui/material/styles';
import { useAppContext } from '../../contexts/AppContext';
import { useCodingWorkspaceBrowser } from '../../contexts/CodingWorkspaceBrowserContext';
import { RIGHT_SIDEBAR_RAIL_OVERLAP_CSS_VAR } from '../../hooks/useRightSidebarInsetCssVar';
import { fetchCodingWorkspaces } from '../../coding/api';
import { isCodingModeEnabled } from '../../coding/selectionStorage';
import { resolveWorkspaceForOpen } from '../../coding/workspaceStorage';
import CodingFileTree from './CodingFileTree';
import CodingFilePreview from './CodingFilePreview';
import CodingGitBadge from './CodingGitBadge';
import CodingBashApprovalCard from './CodingBashApprovalCard';
import CodingDiffView from './CodingDiffView';
import CodingTerminalPanel from './CodingTerminalPanel';
import CodingGitPanel from './CodingGitPanel';
import CodingResizeHandle, {
  useCodingChatWidthPct,
  useCodingTreeWidthPx,
} from './CodingResizeHandle';

/** Высота AppBar / pt:8 у fullscreen-chat — workbench забирает и эту зону. */
const FULLSCREEN_CHAT_TOP_OFFSET_PX = 64;

/**
 * Split рабочей зоны: чат слева + Coding workbench справа (в потоке layout, не оверлей).
 */
export function CodingWorkbenchSplit({ children }: { children: React.ReactNode }) {
  const { open } = useCodingWorkspaceBrowser();
  const [chatPct, setChatPct] = useCodingChatWidthPct(42);

  return (
    <Box
      data-coding-split-root
      sx={{
        position: 'relative',
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        display: 'flex',
        flexDirection: 'row',
        // visible: workbench тянется вверх в pt:8 через negative margin
        overflow: open ? 'visible' : 'hidden',
      }}
    >
      <Box
        sx={{
          position: 'relative',
          zIndex: 1,
          flex: open ? { xs: 0, sm: `0 0 ${chatPct}%` } : 1,
          width: open ? { xs: 0, sm: `${chatPct}%` } : 'auto',
          minWidth: open ? { xs: 0, sm: 280 } : 0,
          maxWidth: open ? { xs: 0, sm: '70%' } : '100%',
          minHeight: 0,
          display: open ? { xs: 'none', sm: 'flex' } : 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          pointerEvents: 'auto',
        }}
      >
        {children}
      </Box>
      {open ? (
        <Box
          sx={{
            display: { xs: 'none', sm: 'flex' },
            alignSelf: 'stretch',
            // Зазор между чатом и coding-панелью (как у «Артефакты»).
            width: 12,
            flexShrink: 0,
            position: 'relative',
          }}
        >
          <CodingResizeHandle
            value={chatPct}
            onChange={setChatPct}
            min={28}
            max={70}
            unit="%"
            containerSelector="[data-coding-split-root]"
            aria-label="Ширина чата и Coding workbench"
          />
        </Box>
      ) : null}
      <CodingWorkspaceBrowser />
    </Box>
  );
}

/** Coding workbench в рабочей зоне чата: дерево | редактор. */
export default function CodingWorkspaceBrowser() {
  const theme = useTheme();
  const isDarkMode = theme.palette.mode === 'dark';
  const {
    open,
    workspacePath,
    selectedPath,
    pendingChanges,
    liveContents,
    bashApprovals,
    openBrowser,
    closeBrowser,
    selectFile,
    acceptChange,
    rejectChange,
    acceptAll,
    rejectAll,
    respondBashApproval,
    refreshToken,
    bumpRefresh,
  } = useCodingWorkspaceBrowser();
  const { state } = useAppContext();
  const chatId = state.currentChatId;
  const [codingOn, setCodingOn] = useState(() => isCodingModeEnabled(chatId));

  useEffect(() => {
    const sync = () => setCodingOn(isCodingModeEnabled(chatId));
    sync();
    window.addEventListener('astrachatCodingSelectionChanged', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('astrachatCodingSelectionChanged', sync);
      window.removeEventListener('storage', sync);
    };
  }, [chatId]);

  const reopenBrowser = () => {
    void (async () => {
      const ws = await resolveWorkspaceForOpen(workspacePath);
      if (ws) openBrowser(ws, selectedPath);
    })();
  };

  const [tab, setTab] = useState<'files' | 'changes' | 'terminal' | 'git'>('files');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hostHint, setHostHint] = useState<string | null>(null);
  const [treeWidthPx, setTreeWidthPx] = useCodingTreeWidthPx(240);

  const pendingForSelected = useMemo(
    () => pendingChanges.find((p) => p.path === selectedPath) || null,
    [pendingChanges, selectedPath],
  );
  const liveForSelected = useMemo(() => {
    if (!selectedPath) return null;
    if (pendingForSelected) return null;
    const text = liveContents[selectedPath];
    return text == null ? null : text;
  }, [liveContents, selectedPath, pendingForSelected]);
  const treeHighlightPaths = useMemo(() => {
    const set = new Set<string>([
      ...pendingChanges.map((p) => p.path),
      ...Object.keys(liveContents),
    ]);
    return Array.from(set);
  }, [pendingChanges, liveContents]);

  useEffect(() => {
    if (!workspacePath) {
      setHostHint(null);
      return;
    }
    let cancelled = false;
    void fetchCodingWorkspaces()
      .then((data) => {
        if (cancelled) return;
        const preset = (data.presets || []).find(
          (p) => p.path === workspacePath || p.path?.replace(/\\/g, '/') === workspacePath.replace(/\\/g, '/'),
        );
        const hint = String(preset?.host_hint || '').trim();
        setHostHint(hint || null);
      })
      .catch(() => {
        if (!cancelled) setHostHint(null);
      });
    return () => {
      cancelled = true;
    };
  }, [workspacePath]);

  // Coding mode выключен — workbench полностью скрыт (и свёрнутая кнопка тоже).
  if (!codingOn) return null;

  // Свёрнуто: кнопка в рабочей зоне справа (не занимает flex-место).
  if (!open) {
    if (!workspacePath) return null;
    return (
      <Tooltip title="Открыть Coding workbench" placement="left">
        <IconButton
          onClick={reopenBrowser}
          aria-label="Открыть Coding workbench"
          sx={{
            position: 'absolute',
            top: 88,
            right: `calc(12px + var(${RIGHT_SIDEBAR_RAIL_OVERLAP_CSS_VAR}, 0px))`,
            zIndex: 28,
            width: 40,
            height: 40,
            bgcolor: 'background.paper',
            border: '1px solid',
            borderColor: 'divider',
            boxShadow: isDarkMode ? '0 4px 16px rgba(0,0,0,0.4)' : '0 4px 16px rgba(0,0,0,0.12)',
            '&:hover': { bgcolor: 'action.hover' },
          }}
        >
          <FolderOpenIcon fontSize="small" color="primary" />
        </IconButton>
      </Tooltip>
    );
  }

  if (!workspacePath) return null;

  const onAccept = async (path: string) => {
    setBusy(true);
    setError(null);
    const res = await acceptChange(path);
    setBusy(false);
    if (!res.ok) setError(res.error || 'Accept failed');
  };

  const onAcceptAll = async () => {
    setBusy(true);
    setError(null);
    const res = await acceptAll();
    setBusy(false);
    if (!res.ok) setError(res.error || 'Accept all failed');
  };

  return (
    <Box
      role="complementary"
      aria-label="Coding workspace browser"
      sx={{
        // В потоке рядом с чатом; тянется на всю высоту страницы (включая зону pt:8).
        position: 'relative',
        zIndex: 0,
        flex: { xs: 1, sm: '1 1 auto' },
        minWidth: { xs: 0, sm: 280 },
        height: {
          xs: '100%',
          sm: `calc(100% + ${FULLSCREEN_CHAT_TOP_OFFSET_PX}px)`,
        },
        marginTop: { xs: 0, sm: `-${FULLSCREEN_CHAT_TOP_OFFSET_PX}px` },
        display: 'flex',
        flexDirection: 'column',
        bgcolor: 'background.paper',
        boxSizing: 'border-box',
        overflow: 'hidden',
        borderLeft: '1px solid',
        borderColor: 'divider',
        borderRadius: { xs: 0, sm: '12px 0 0 0' },
        pr: `var(${RIGHT_SIDEBAR_RAIL_OVERLAP_CSS_VAR}, 0px)`,
      }}
    >
      <Box
        sx={{
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          px: 1.25,
          py: 0.75,
          borderBottom: '1px solid',
          borderColor: 'divider',
          minWidth: 0,
        }}
      >
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography
            variant="caption"
            sx={{
              fontWeight: 700,
              display: 'block',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            }}
            title={workspacePath}
          >
            {workspacePath}
          </Typography>
          {hostHint ? (
            <Typography
              variant="caption"
              sx={{
                display: 'block',
                color: 'text.secondary',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                fontSize: '0.65rem',
              }}
              title={hostHint}
            >
              ПК: {hostHint}
            </Typography>
          ) : null}
        </Box>
        <CodingGitBadge workspace={workspacePath} refreshToken={refreshToken} />
        {bashApprovals.length > 0 ? (
          <Chip size="small" color="error" label={`bash ${bashApprovals.length}`} />
        ) : null}
        {pendingChanges.length > 0 ? (
          <Chip size="small" color="warning" label={`${pendingChanges.length} changes`} />
        ) : null}
        <Tooltip title="Свернуть">
          <IconButton size="small" onClick={closeBrowser} aria-label="Свернуть workspace browser">
            <CollapseIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Box>

      <Tabs
        value={tab}
        onChange={(_, v) => setTab(v)}
        variant="scrollable"
        scrollButtons="auto"
        sx={{ minHeight: 36, borderBottom: '1px solid', borderColor: 'divider', flexShrink: 0 }}
      >
        <Tab value="files" label="Files" sx={{ minHeight: 36, py: 0, fontSize: 12, minWidth: 64 }} />
        <Tab
          value="changes"
          label={`Changes${pendingChanges.length ? ` (${pendingChanges.length})` : ''}`}
          sx={{ minHeight: 36, py: 0, fontSize: 12, minWidth: 72 }}
        />
        <Tab value="terminal" label="Terminal" sx={{ minHeight: 36, py: 0, fontSize: 12, minWidth: 72 }} />
        <Tab value="git" label="Git" sx={{ minHeight: 36, py: 0, fontSize: 12, minWidth: 56 }} />
      </Tabs>

      {error ? (
        <Alert severity="error" sx={{ mx: 1, mt: 1, py: 0 }} onClose={() => setError(null)}>
          {error}
        </Alert>
      ) : null}

      {bashApprovals.length > 0 ? (
        <Box sx={{ px: 1, pt: 1, display: 'flex', flexDirection: 'column', gap: 1, flexShrink: 0 }}>
          {bashApprovals.map((req) => (
            <CodingBashApprovalCard
              key={req.approvalId}
              request={req}
              onDecide={(decision) => respondBashApproval(req.approvalId, decision)}
            />
          ))}
        </Box>
      ) : null}

      {tab === 'files' ? (
        <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {/* Горизонтальный split как в Cursor/Hermes: дерево | код */}
          <Box
            data-coding-files-split
            sx={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: { xs: 'column', sm: 'row' },
            }}
          >
            <Box
              sx={{
                width: { xs: '100%', sm: treeWidthPx },
                flexShrink: 0,
                height: { xs: '36%', sm: 'auto' },
                minHeight: { xs: 140, sm: 0 },
                borderBottom: { xs: '1px solid', sm: 'none' },
                borderColor: 'divider',
                overflow: 'hidden',
              }}
            >
              <CodingFileTree
                workspace={workspacePath}
                selectedPath={selectedPath}
                onSelectFile={selectFile}
                refreshToken={refreshToken}
                isDarkMode={isDarkMode}
                onFsMutated={bumpRefresh}
                pendingPaths={treeHighlightPaths}
              />
            </Box>
            <Box
              sx={{
                display: { xs: 'none', sm: 'flex' },
                alignSelf: 'stretch',
                width: 5,
                flexShrink: 0,
                position: 'relative',
                bgcolor: 'transparent',
              }}
            >
              <CodingResizeHandle
                value={treeWidthPx}
                onChange={setTreeWidthPx}
                min={140}
                max={480}
                unit="px"
                showDivider
                aria-label="Ширина дерева файлов"
              />
            </Box>
            <Box sx={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
              <Box
                sx={{
                  flexShrink: 0,
                  px: 1.25,
                  height: 36,
                  minHeight: 36,
                  boxSizing: 'border-box',
                  borderBottom: '1px solid',
                  borderColor: 'divider',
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
                    lineHeight: 1,
                    color: selectedPath ? 'text.primary' : 'text.secondary',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={selectedPath || undefined}
                >
                  {selectedPath
                    ? selectedPath.split(/[/\\]/).filter(Boolean).pop() || selectedPath
                    : 'Выберите файл в дереве'}
                  {pendingForSelected ? '  · staged' : liveForSelected != null ? '  · writing…' : ''}
                </Typography>
              </Box>
              <Box sx={{ flex: 1, minHeight: 0 }}>
                <CodingFilePreview
                  workspace={workspacePath}
                  path={selectedPath}
                  refreshToken={refreshToken}
                  isDarkMode={isDarkMode}
                  pendingContent={pendingForSelected?.content}
                  pendingDiff={pendingForSelected?.diff}
                  pendingOldContent={pendingForSelected?.oldContent}
                  liveContent={liveForSelected}
                  hidePathHeader
                  onSaved={bumpRefresh}
                />
              </Box>
            </Box>
          </Box>
          {pendingForSelected ? (
            <Box
              sx={{
                flexShrink: 0,
                display: 'flex',
                gap: 1,
                px: 1.25,
                py: 1,
                borderTop: '1px solid',
                borderColor: 'divider',
              }}
            >
              <Button
                size="small"
                variant="contained"
                color="success"
                disabled={busy}
                startIcon={<CheckIcon />}
                onClick={() => void onAccept(pendingForSelected.path)}
              >
                Accept
              </Button>
              <Button
                size="small"
                variant="outlined"
                color="inherit"
                disabled={busy}
                startIcon={<CloseIcon />}
                onClick={() => rejectChange(pendingForSelected.path)}
              >
                Reject
              </Button>
            </Box>
          ) : null}
        </Box>
      ) : null}

      {tab === 'changes' ? (
        <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto', p: 1.25, display: 'flex', flexDirection: 'column', gap: 1 }}>
          {pendingChanges.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              Нет отложенных изменений. Write/edit/delete агента появляются здесь и ждут Accept/Reject.
            </Typography>
          ) : (
            <>
              <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                <Button size="small" variant="contained" color="success" disabled={busy} onClick={() => void onAcceptAll()}>
                  Accept all
                </Button>
                <Button size="small" variant="outlined" disabled={busy} onClick={rejectAll}>
                  Reject all
                </Button>
              </Box>
              {pendingChanges.map((change) => (
                <Box
                  key={change.id}
                  sx={{
                    border: '1px solid',
                    borderColor: 'divider',
                    borderRadius: 1,
                    p: 1,
                    cursor: 'pointer',
                    bgcolor: selectedPath === change.path ? 'action.selected' : 'transparent',
                  }}
                  onClick={() => selectFile(change.path)}
                >
                  <Typography
                    variant="caption"
                    sx={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontWeight: 600 }}
                  >
                    {change.action}: {change.path}
                  </Typography>
                  <Box sx={{ mt: 0.75 }}>
                    <CodingDiffView
                      diff={change.diff}
                      oldContent={change.oldContent}
                      newContent={change.content}
                      isDarkMode={isDarkMode}
                      maxHeight={320}
                    />
                  </Box>
                  <Box sx={{ display: 'flex', gap: 1, mt: 0.75 }}>
                    <Button
                      size="small"
                      variant="contained"
                      color="success"
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        void onAccept(change.path);
                      }}
                    >
                      Accept
                    </Button>
                    <Button
                      size="small"
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        rejectChange(change.path);
                      }}
                    >
                      Reject
                    </Button>
                  </Box>
                </Box>
              ))}
            </>
          )}
        </Box>
      ) : null}

      {tab === 'terminal' ? (
        <Box sx={{ flex: 1, minHeight: 0 }}>
          <CodingTerminalPanel workspace={workspacePath} isDarkMode={isDarkMode} />
        </Box>
      ) : null}

      {tab === 'git' ? (
        <Box sx={{ flex: 1, minHeight: 0 }}>
          <CodingGitPanel
            workspace={workspacePath}
            refreshToken={refreshToken}
            isDarkMode={isDarkMode}
            onCommitted={() => bumpRefresh()}
            onWorkspaceChange={(path) => {
              if (path) openBrowser(path);
            }}
          />
        </Box>
      ) : null}
    </Box>
  );
}
