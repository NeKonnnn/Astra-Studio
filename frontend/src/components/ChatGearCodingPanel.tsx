import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Box, Button, Chip, FormControlLabel, Switch, TextField, Typography } from '@mui/material';
import { Code as CodeIcon } from '@mui/icons-material';
import { CHAT_GEAR_SCROLL_AREA_NO_VISIBLE_SCROLLBAR_SX, MENU_ACTION_TEXT_SIZE } from '../constants/menuStyles';
import { useAppActions } from '../contexts/AppContext';
import { fetchCodingAgentStatus } from '../coding/api';
import WorkspacePicker from './WorkspacePicker';
import {
  isCodingAllowMcpEnabled,
  isCodingBashApprovalEnabled,
  isCodingModeEnabled,
  isCodingPlanModeEnabled,
  setCodingAllowMcpEnabled,
  setCodingBashApprovalEnabled,
  setCodingModeEnabled,
  setCodingPlanModeEnabled,
} from '../coding/selectionStorage';
import { disableAllGenerationModes } from '../imageGeneration/selectionStorage';
import {
  clearApprovedPlan,
  getApprovedPlan,
  getDraftPlan,
  setApprovedPlan,
  setDraftPlan,
} from '../coding/planStorage';
import { resolveWorkspaceForOpen } from '../coding/workspaceStorage';
import { useCodingWorkspaceBrowser } from '../contexts/CodingWorkspaceBrowserContext';

interface ChatGearCodingPanelProps {
  isDarkMode: boolean;
  chatId: string | null | undefined;
  projectId?: string | null;
}

export default function ChatGearCodingPanel({ isDarkMode, chatId, projectId }: ChatGearCodingPanelProps) {
  const { getProjectById, updateProject, getChatById } = useAppActions();
  const { openBrowser, open: browserOpen } = useCodingWorkspaceBrowser();
  const muted = isDarkMode ? 'rgba(255,255,255,0.65)' : 'rgba(0,0,0,0.6)';
  const text = isDarkMode ? 'rgba(255,255,255,0.95)' : 'rgba(0,0,0,0.9)';

  const resolvedProjectId = useMemo(() => {
    if (projectId) return projectId;
    if (!chatId) return null;
    return getChatById(chatId)?.projectId || null;
  }, [projectId, chatId, getChatById]);

  const project = resolvedProjectId ? getProjectById(resolvedProjectId) : null;

  const [codingOn, setCodingOn] = useState(() => isCodingModeEnabled(chatId));
  const [planOn, setPlanOn] = useState(() => isCodingPlanModeEnabled(chatId));
  const [bashApprovalOn, setBashApprovalOn] = useState(() => isCodingBashApprovalEnabled(chatId));
  const [allowMcpOn, setAllowMcpOn] = useState(() => isCodingAllowMcpEnabled(chatId));
  const [workspaceDraft, setWorkspaceDraft] = useState(project?.workspacePath || '');
  /** true только если сервер ЯВНО вернул enabled=false. Ошибка запроса не блокирует тумблер. */
  const [serverDisabled, setServerDisabled] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [draftPlan, setDraftPlanState] = useState(() => getDraftPlan(chatId));
  const [approvedPlan, setApprovedPlanState] = useState(() => getApprovedPlan(chatId));

  useEffect(() => {
    setCodingOn(isCodingModeEnabled(chatId));
    setPlanOn(isCodingPlanModeEnabled(chatId));
    setBashApprovalOn(isCodingBashApprovalEnabled(chatId));
    setAllowMcpOn(isCodingAllowMcpEnabled(chatId));
  }, [chatId]);

  useEffect(() => {
    const sync = () => {
      setCodingOn(isCodingModeEnabled(chatId));
      setPlanOn(isCodingPlanModeEnabled(chatId));
      setBashApprovalOn(isCodingBashApprovalEnabled(chatId));
      setAllowMcpOn(isCodingAllowMcpEnabled(chatId));
    };
    window.addEventListener('astrachatCodingSelectionChanged', sync);
    return () => window.removeEventListener('astrachatCodingSelectionChanged', sync);
  }, [chatId]);

  useEffect(() => {
    setWorkspaceDraft(project?.workspacePath || '');
  }, [project?.workspacePath, project?.id]);

  useEffect(() => {
    setDraftPlanState(getDraftPlan(chatId));
    setApprovedPlanState(getApprovedPlan(chatId));
  }, [chatId]);

  useEffect(() => {
    const sync = () => {
      setDraftPlanState(getDraftPlan(chatId));
      setApprovedPlanState(getApprovedPlan(chatId));
    };
    window.addEventListener('astrachatCodingPlanChanged', sync);
    return () => window.removeEventListener('astrachatCodingPlanChanged', sync);
  }, [chatId]);

  useEffect(() => {
    let cancelled = false;
    void fetchCodingAgentStatus()
      .then((s) => {
        if (cancelled) return;
        setServerDisabled(s.enabled === false);
        setStatusError(null);
      })
      .catch((e: any) => {
        if (cancelled) return;
        setServerDisabled(false);
        setStatusError(e?.message || 'Не удалось проверить статус coding agent');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleCoding = useCallback(
    (_: React.ChangeEvent<HTMLInputElement>, checked: boolean) => {
      if (serverDisabled) return;
      setCodingOn(checked);
      setCodingModeEnabled(chatId, checked);
      if (checked) {
        disableAllGenerationModes(chatId);
      }
      window.dispatchEvent(new CustomEvent('astrachatCodingSelectionChanged'));
    },
    [chatId, serverDisabled],
  );

  const togglePlan = useCallback(
    (_: React.ChangeEvent<HTMLInputElement>, checked: boolean) => {
      setPlanOn(checked);
      setCodingPlanModeEnabled(chatId, checked);
      window.dispatchEvent(new CustomEvent('astrachatCodingSelectionChanged'));
    },
    [chatId],
  );

  const toggleBashApproval = useCallback(
    (_: React.ChangeEvent<HTMLInputElement>, checked: boolean) => {
      setBashApprovalOn(checked);
      setCodingBashApprovalEnabled(chatId, checked);
      window.dispatchEvent(new CustomEvent('astrachatCodingSelectionChanged'));
    },
    [chatId],
  );

  const toggleAllowMcp = useCallback(
    (_: React.ChangeEvent<HTMLInputElement>, checked: boolean) => {
      setAllowMcpOn(checked);
      setCodingAllowMcpEnabled(chatId, checked);
      window.dispatchEvent(new CustomEvent('astrachatCodingSelectionChanged'));
    },
    [chatId],
  );

  const codingSwitchDisabled = serverDisabled;

  const handleWorkspaceChange = useCallback(
    (path: string) => {
      setWorkspaceDraft(path);
      if (project) {
        updateProject(project.id, { workspacePath: path.trim() || undefined });
      }
    },
    [project, updateProject],
  );

  const handleOpenBrowser = useCallback(() => {
    void (async () => {
      const ws = await resolveWorkspaceForOpen(project?.workspacePath || workspaceDraft);
      if (ws) openBrowser(ws);
    })();
  }, [openBrowser, project?.workspacePath, workspaceDraft]);

  if (!chatId) {
    return (
      <Box sx={{ p: 1.5, maxWidth: 320 }}>
        <Typography variant="body2" sx={{ color: muted, fontSize: MENU_ACTION_TEXT_SIZE }}>
          Выберите чат, чтобы настроить Coding agent.
        </Typography>
      </Box>
    );
  }

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: 0,
        overflow: 'hidden',
        maxWidth: 360,
      }}
    >
      {/* Всё в одном скролле — иначе тумблеры съедают высоту и workspace «уезжает» под пилюлю ввода */}
      <Box
        sx={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          px: 1.5,
          pt: 1.5,
          pb: 1.5,
          display: 'flex',
          flexDirection: 'column',
          gap: 1,
          ...CHAT_GEAR_SCROLL_AREA_NO_VISIBLE_SCROLLBAR_SX,
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <CodeIcon sx={{ fontSize: 18, color: text }} />
          <Typography sx={{ color: text, fontSize: MENU_ACTION_TEXT_SIZE, fontWeight: 600 }}>
            Coding agent
          </Typography>
          {serverDisabled && <Chip size="small" label="выключен на сервере" color="warning" />}
        </Box>

        {serverDisabled ? (
          <Alert severity="error" sx={{ py: 0.25, fontSize: 12 }}>
            Coding agent отключён в конфиге сервера (`coding_agent.enabled` / `CODING_AGENT_ENABLED`).
          </Alert>
        ) : null}

        {statusError && !serverDisabled ? (
          <Alert severity="info" sx={{ py: 0.25, fontSize: 12 }}>
            Статус сервера недоступен ({statusError}). Тумблер всё равно можно включить.
          </Alert>
        ) : null}

        {!codingOn && !serverDisabled && (
          <Alert severity="warning" sx={{ py: 0.25, fontSize: 12 }}>
            Coding выключен — сообщения идут в обычный чат.
          </Alert>
        )}

        <FormControlLabel
          control={
            <Switch
              size="small"
              checked={codingOn && !serverDisabled}
              onChange={toggleCoding}
              disabled={codingSwitchDisabled}
            />
          }
          label={<Typography sx={{ color: text, fontSize: MENU_ACTION_TEXT_SIZE }}>Включить Coding</Typography>}
        />

        <FormControlLabel
          control={<Switch size="small" checked={planOn} onChange={togglePlan} disabled={!codingOn || serverDisabled} />}
          label={<Typography sx={{ color: text, fontSize: MENU_ACTION_TEXT_SIZE }}>Plan mode (только чтение)</Typography>}
        />

        <FormControlLabel
          control={
            <Switch
              size="small"
              checked
              disabled
            />
          }
          label={
            <Typography sx={{ color: text, fontSize: MENU_ACTION_TEXT_SIZE }}>
              Staging Accept/Reject (всегда в BUILD)
            </Typography>
          }
        />

        <FormControlLabel
          control={
            <Switch
              size="small"
              checked={bashApprovalOn}
              onChange={toggleBashApproval}
              disabled={!codingOn || serverDisabled || planOn}
            />
          }
          label={
            <Typography sx={{ color: text, fontSize: MENU_ACTION_TEXT_SIZE }}>
              Bash approval (Allow once/session/always)
            </Typography>
          }
        />

        <FormControlLabel
          control={
            <Switch
              size="small"
              checked={allowMcpOn}
              onChange={toggleAllowMcp}
              disabled={!codingOn || serverDisabled}
            />
          }
          label={
            <Typography sx={{ color: text, fontSize: MENU_ACTION_TEXT_SIZE }}>
              MCP вместе с Coding
            </Typography>
          }
        />

        <Typography variant="caption" sx={{ color: muted, mt: 0.5 }}>
          Workspace{project ? ` «${project.name}»` : ' (привяжите чат к проекту)'}
        </Typography>

        <Alert severity="info" sx={{ py: 0.25, fontSize: 11 }}>
          Папка ПК монтируется в Docker (F:/test_CLI → /workspaces/test_CLI). Дерево файлов — справа в чате.
        </Alert>

        <WorkspacePicker
          value={workspaceDraft}
          onChange={handleWorkspaceChange}
          disabled={!project}
          isDarkMode={isDarkMode}
          compact
          showGlobalDefault
          autoPickDefault={codingOn}
        />

        <Button
          size="small"
          variant={browserOpen ? 'outlined' : 'contained'}
          disabled={!codingOn}
          onClick={handleOpenBrowser}
        >
          {browserOpen ? 'Фокус на дерево файлов' : 'Открыть дерево файлов'}
        </Button>

        <Typography variant="caption" sx={{ color: muted }}>
          {!planOn
            ? 'BUILD: файлы ждут Accept/Reject. '
            : ''}
          {bashApprovalOn && !planOn
            ? 'Bash требует approve. '
            : 'Bash без approve. '}
          {allowMcpOn ? 'MCP tools доступны в том же loop.' : 'MCP при Coding отключён.'}
        </Typography>

        <Typography variant="caption" sx={{ color: muted }}>
          План (checklist)
        </Typography>

        <TextField
          size="small"
          fullWidth
          multiline
          minRows={2}
          maxRows={6}
          disabled={!codingOn}
          placeholder={'- [ ] шаг 1\n- [ ] шаг 2'}
          value={draftPlan}
          onChange={(e) => {
            setDraftPlanState(e.target.value);
            setDraftPlan(chatId, e.target.value);
          }}
          sx={{
            '& .MuiInputBase-input': { color: text, fontSize: 12, fontFamily: 'monospace' },
          }}
        />

        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          <Button
            size="small"
            variant="contained"
            disabled={!codingOn || !draftPlan.trim()}
            onClick={() => {
              setApprovedPlan(chatId, draftPlan);
              setApprovedPlanState(draftPlan.trim());
              setCodingPlanModeEnabled(chatId, false);
              setPlanOn(false);
              window.dispatchEvent(new CustomEvent('astrachatCodingSelectionChanged'));
            }}
          >
            Одобрить план → Build
          </Button>
          <Button
            size="small"
            variant="text"
            disabled={!approvedPlan}
            onClick={() => {
              clearApprovedPlan(chatId);
              setApprovedPlanState('');
            }}
          >
            Сбросить план
          </Button>
        </Box>

        {approvedPlan && (
          <Alert severity="success" sx={{ py: 0.25, fontSize: 12 }}>
            Активный план: {approvedPlan.split('\n').filter((l) => l.trim()).length} строк
          </Alert>
        )}
      </Box>
    </Box>
  );
}
