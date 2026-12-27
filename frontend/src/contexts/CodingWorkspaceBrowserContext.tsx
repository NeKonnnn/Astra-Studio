import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { deleteCodingFs, writeCodingFs } from '../coding/api';
import { isCodingModeEnabled } from '../coding/selectionStorage';
import type { CodingPendingChange } from '../coding/types';
import type {
  BashApprovalDecision,
  BashApprovalRequest,
} from '../components/coding/CodingBashApprovalCard';
import { useAppContext } from './AppContext';

export type CodingLiveProgress = {
  active: boolean;
  message: string;
  round?: number;
  elapsedSec?: number;
  phase?: 'llm_wait' | 'tools' | string;
};

type CodingWorkspaceBrowserContextValue = {
  open: boolean;
  workspacePath: string | null;
  selectedPath: string | null;
  pendingChanges: CodingPendingChange[];
  /** Мгновенный контент после write (auto-apply), пока диск/refresh догоняет — как в Cursor. */
  liveContents: Record<string, string>;
  bashApprovals: BashApprovalRequest[];
  /** Статус ожидания LLM / coding progress (heartbeat), чтобы UI не выглядел «зависшим». */
  liveProgress: CodingLiveProgress | null;
  openBrowser: (workspacePath: string, filePath?: string | null) => void;
  closeBrowser: () => void;
  selectFile: (path: string) => void;
  upsertPendingChange: (change: Omit<CodingPendingChange, 'id'> & { id?: string }) => void;
  rejectChange: (path: string) => void;
  rejectAll: () => void;
  acceptChange: (path: string) => Promise<{ ok: boolean; error?: string }>;
  acceptAll: () => Promise<{ ok: boolean; error?: string }>;
  respondBashApproval: (approvalId: string, decision: BashApprovalDecision) => void;
  refreshToken: number;
  bumpRefresh: () => void;
};

const CodingWorkspaceBrowserContext =
  createContext<CodingWorkspaceBrowserContextValue | null>(null);

function makeId(path: string): string {
  return `${path}::${Date.now()}::${Math.random().toString(36).slice(2, 8)}`;
}

export function useCodingWorkspaceBrowser(): CodingWorkspaceBrowserContextValue {
  const ctx = useContext(CodingWorkspaceBrowserContext);
  if (!ctx) {
    return {
      open: false,
      workspacePath: null,
      selectedPath: null,
      pendingChanges: [],
      liveContents: {},
      bashApprovals: [],
      liveProgress: null,
      openBrowser: () => {
        console.warn('CodingWorkspaceBrowserProvider отсутствует');
      },
      closeBrowser: () => undefined,
      selectFile: () => undefined,
      upsertPendingChange: () => undefined,
      rejectChange: () => undefined,
      rejectAll: () => undefined,
      acceptChange: async () => ({ ok: false, error: 'no provider' }),
      acceptAll: async () => ({ ok: false, error: 'no provider' }),
      respondBashApproval: () => undefined,
      refreshToken: 0,
      bumpRefresh: () => undefined,
    };
  }
  return ctx;
}

export function CodingWorkspaceBrowserProvider({ children }: { children: React.ReactNode }) {
  const { state } = useAppContext();
  const chatId = state.currentChatId;
  const [open, setOpen] = useState(false);
  const [workspacePath, setWorkspacePath] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [pendingChanges, setPendingChanges] = useState<CodingPendingChange[]>([]);
  const [liveContents, setLiveContents] = useState<Record<string, string>>({});
  const [bashApprovals, setBashApprovals] = useState<BashApprovalRequest[]>([]);
  const [liveProgress, setLiveProgress] = useState<CodingLiveProgress | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const prevChatRef = useRef<string | null>(null);
  const hydratedChatRef = useRef<string | null>(null);

  const bumpRefresh = useCallback(() => setRefreshToken((n) => n + 1), []);

  // После Stop/F5 staged-правки лежат в metadata сообщения, не в памяти вкладки.
  useEffect(() => {
    const nextChat = chatId ?? null;
    if (prevChatRef.current !== nextChat) {
      prevChatRef.current = nextChat;
      hydratedChatRef.current = null;
      setPendingChanges([]);
      setLiveContents({});
    }
    if (!chatId || hydratedChatRef.current === chatId) return;
    const chat = state.chats.find((c) => c.id === chatId);
    if (!chat || chat.messagesUnloaded) return;
    hydratedChatRef.current = chatId;
    const byPath = new Map<string, CodingPendingChange>();
    for (const message of chat.messages) {
      for (const raw of message.codingPendingChanges || []) {
        const path = String(raw.path || '').trim();
        if (!path) continue;
        const action = raw.action === 'delete' || raw.action === 'edit' || raw.action === 'patch'
          ? raw.action
          : 'write';
        byPath.set(path, {
          id: `${path}::restored`,
          workspace: String(raw.workspace || ''),
          path,
          action,
          content: raw.content == null ? null : String(raw.content),
          oldContent: raw.oldContent == null ? null : String(raw.oldContent),
          diff: raw.diff == null ? null : String(raw.diff),
          timestamp: typeof raw.timestamp === 'number' ? raw.timestamp : Date.now(),
        });
      }
    }
    if (!byPath.size) return;
    const items: CodingPendingChange[] = [];
    byPath.forEach((item) => items.push(item));
    setPendingChanges(items);
    const ws = items.find((item) => item.workspace)?.workspace;
    if (ws) setWorkspacePath(ws);
    setSelectedPath(items[items.length - 1].path);
    setOpen(true);
  }, [chatId, state.chats]);

  const openBrowser = useCallback((ws: string, filePath?: string | null) => {
    const trimmed = String(ws || '').trim();
    if (!trimmed) return;
    setWorkspacePath(trimmed);
    setSelectedPath(filePath ? String(filePath).trim() || null : null);
    setOpen(true);
  }, []);

  const closeBrowser = useCallback(() => setOpen(false), []);

  // Выключение Coding mode текущего чата → спрятать workbench.
  React.useEffect(() => {
    const onCodingSelection = () => {
      if (!isCodingModeEnabled(chatId)) setOpen(false);
    };
    // Смена чата: не оставлять панель от предыдущего чата, если там coding off.
    if (!isCodingModeEnabled(chatId)) setOpen(false);
    window.addEventListener('astrachatCodingSelectionChanged', onCodingSelection);
    window.addEventListener('storage', onCodingSelection);
    return () => {
      window.removeEventListener('astrachatCodingSelectionChanged', onCodingSelection);
      window.removeEventListener('storage', onCodingSelection);
    };
  }, [chatId]);

  const selectFile = useCallback((path: string) => {
    setSelectedPath(String(path || '').trim() || null);
    setOpen(true);
  }, []);

  const upsertPendingChange = useCallback(
    (change: Omit<CodingPendingChange, 'id'> & { id?: string }) => {
      const path = String(change.path || '').trim();
      if (!path) return;
      setPendingChanges((prev) => {
        const next: CodingPendingChange = {
          id: change.id || makeId(path),
          workspace: change.workspace,
          path,
          action: change.action,
          content: change.content,
          oldContent: change.oldContent,
          diff: change.diff,
          timestamp: change.timestamp || Date.now(),
        };
        const without = prev.filter((p) => p.path !== path);
        return [...without, next];
      });
      if (change.workspace) {
        setWorkspacePath(change.workspace);
      }
      setSelectedPath(path);
      setOpen(true);
    },
    [],
  );

  const respondBashApproval = useCallback((approvalId: string, decision: BashApprovalDecision) => {
    const id = String(approvalId || '').trim();
    if (!id) return;
    setBashApprovals((prev) => prev.filter((a) => a.approvalId !== id));
    window.dispatchEvent(
      new CustomEvent('astrachatCodingBashApprovalRespond', {
        detail: { approval_id: id, decision },
      }),
    );
  }, []);

  React.useEffect(() => {
    const onPending = (ev: Event) => {
      const detail = (ev as CustomEvent).detail || {};
      const path = String(detail.path || '').trim();
      if (!path) return;
      const action = String(detail.action || 'write') as CodingPendingChange['action'];
      upsertPendingChange({
        workspace: String(detail.workspace || ''),
        path,
        action: action === 'delete' || action === 'edit' || action === 'patch' ? action : 'write',
        content: detail.content == null ? null : String(detail.content),
        oldContent: detail.oldContent == null ? null : String(detail.oldContent),
        diff: detail.diff == null ? null : String(detail.diff),
        timestamp: typeof detail.timestamp === 'number' ? detail.timestamp : Date.now(),
      });
    };
    const onBash = (ev: Event) => {
      const detail = (ev as CustomEvent).detail || {};
      const approvalId = String(detail.approvalId || detail.approval_id || '').trim();
      const command = String(detail.command || '').trim();
      if (!approvalId || !command) return;
      const next: BashApprovalRequest = {
        approvalId,
        command,
        workspace: detail.workspace ? String(detail.workspace) : undefined,
        chatId: detail.chatId || detail.chat_id || null,
      };
      setBashApprovals((prev) => {
        const without = prev.filter((a) => a.approvalId !== approvalId);
        return [...without, next];
      });
      if (next.workspace) setWorkspacePath(next.workspace);
      setOpen(true);
    };
    const onBashDone = (ev: Event) => {
      const detail = (ev as CustomEvent).detail || {};
      const approvalId = String(detail.approvalId || detail.approval_id || '').trim();
      if (!approvalId) return;
      setBashApprovals((prev) => prev.filter((a) => a.approvalId !== approvalId));
    };
    const onOpenBrowser = (ev: Event) => {
      const detail = (ev as CustomEvent).detail || {};
      const ws = String(detail.workspace || '').trim();
      if (!ws) return;
      openBrowser(ws, detail.filePath || detail.path || null);
    };
    const onFsChanged = (ev: Event) => {
      const detail = (ev as CustomEvent).detail || {};
      const ws = String(detail.workspace || '').trim();
      const path = String(detail.path || detail.filePath || '').trim();
      if (ws) setWorkspacePath(ws);
      if (path) setSelectedPath(path);
      if (ws || path) setOpen(true);
      bumpRefresh();
    };
    const onFileChange = (ev: Event) => {
      const detail = (ev as CustomEvent).detail || {};
      const path = String(detail.path || '').trim();
      if (!path) return;
      const ws = String(detail.workspace || '').trim();
      const staged = Boolean(detail.staged);
      const content = detail.content == null ? null : String(detail.content);
      const action = String(detail.action || 'write') as CodingPendingChange['action'];
      if (ws) setWorkspacePath(ws);
      setSelectedPath(path);
      setOpen(true);
      if (staged) {
        upsertPendingChange({
          workspace: ws,
          path,
          action: action === 'delete' || action === 'edit' || action === 'patch' ? action : 'write',
          content,
          oldContent: detail.oldContent == null ? null : String(detail.oldContent),
          diff: detail.diff == null ? null : String(detail.diff),
          timestamp: typeof detail.timestamp === 'number' ? detail.timestamp : Date.now(),
        });
      } else if (content != null && action !== 'delete') {
        setLiveContents((prev) => ({ ...prev, [path]: content }));
      } else if (action === 'delete') {
        setLiveContents((prev) => {
          const next = { ...prev };
          delete next[path];
          return next;
        });
        setPendingChanges((prev) => prev.filter((p) => p.path !== path));
      }
      bumpRefresh();
    };
    const onProgress = (ev: Event) => {
      const detail = (ev as CustomEvent).detail;
      if (!detail || detail.active === false) {
        setLiveProgress(null);
        return;
      }
      const message = String(detail.message || '').trim();
      if (!message) {
        setLiveProgress(null);
        return;
      }
      setLiveProgress({
        active: true,
        message,
        round: typeof detail.round === 'number' ? detail.round : undefined,
        elapsedSec: typeof detail.elapsedSec === 'number' ? detail.elapsedSec : undefined,
        phase: detail.phase ? String(detail.phase) : undefined,
      });
    };
    window.addEventListener('astrachatCodingPendingChange', onPending as EventListener);
    window.addEventListener('astrachatCodingBashApproval', onBash as EventListener);
    window.addEventListener('astrachatCodingBashApprovalDone', onBashDone as EventListener);
    window.addEventListener('astrachatCodingOpenBrowser', onOpenBrowser as EventListener);
    window.addEventListener('astrachatCodingFsChanged', onFsChanged as EventListener);
    window.addEventListener('astrachatCodingFileChange', onFileChange as EventListener);
    window.addEventListener('astrachatCodingProgress', onProgress as EventListener);
    return () => {
      window.removeEventListener('astrachatCodingPendingChange', onPending as EventListener);
      window.removeEventListener('astrachatCodingBashApproval', onBash as EventListener);
      window.removeEventListener('astrachatCodingBashApprovalDone', onBashDone as EventListener);
      window.removeEventListener('astrachatCodingOpenBrowser', onOpenBrowser as EventListener);
      window.removeEventListener('astrachatCodingFsChanged', onFsChanged as EventListener);
      window.removeEventListener('astrachatCodingFileChange', onFileChange as EventListener);
      window.removeEventListener('astrachatCodingProgress', onProgress as EventListener);
    };
  }, [upsertPendingChange, openBrowser, bumpRefresh]);

  const rejectChange = useCallback((path: string) => {
    setPendingChanges((prev) => prev.filter((p) => p.path !== path));
  }, []);

  const rejectAll = useCallback(() => setPendingChanges([]), []);

  const acceptChange = useCallback(
    async (path: string) => {
      const item = pendingChanges.find((p) => p.path === path);
      const ws = item?.workspace || workspacePath;
      if (!item || !ws) return { ok: false, error: 'Нет pending-изменения' };
      try {
        if (item.action === 'delete') {
          const res = await deleteCodingFs(ws, item.path);
          if (!res.ok) return { ok: false, error: res.error || 'delete failed' };
        } else {
          const res = await writeCodingFs(ws, item.path, item.content ?? '');
          if (!res.ok) return { ok: false, error: res.error || 'write failed' };
        }
        setPendingChanges((prev) => prev.filter((p) => p.path !== path));
        bumpRefresh();
        return { ok: true };
      } catch (e: any) {
        return { ok: false, error: e?.message || String(e) };
      }
    },
    [pendingChanges, workspacePath, bumpRefresh],
  );

  const acceptAll = useCallback(async () => {
    const items = [...pendingChanges];
    for (const item of items) {
      const res = await acceptChange(item.path);
      if (!res.ok) return res;
    }
    return { ok: true };
  }, [pendingChanges, acceptChange]);

  const value = useMemo(
    () => ({
      open,
      workspacePath,
      selectedPath,
      pendingChanges,
      liveContents,
      bashApprovals,
      liveProgress,
      openBrowser,
      closeBrowser,
      selectFile,
      upsertPendingChange,
      rejectChange,
      rejectAll,
      acceptChange,
      acceptAll,
      respondBashApproval,
      refreshToken,
      bumpRefresh,
    }),
    [
      open,
      workspacePath,
      selectedPath,
      pendingChanges,
      liveContents,
      bashApprovals,
      liveProgress,
      openBrowser,
      closeBrowser,
      selectFile,
      upsertPendingChange,
      rejectChange,
      rejectAll,
      acceptChange,
      acceptAll,
      respondBashApproval,
      refreshToken,
      bumpRefresh,
    ],
  );

  return (
    <CodingWorkspaceBrowserContext.Provider value={value}>
      {children}
    </CodingWorkspaceBrowserContext.Provider>
  );
}
