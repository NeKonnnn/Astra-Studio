import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { io, Socket } from 'socket.io-client';
import { CHAT_DELETED_EVENT, useAppActions, useAppContext } from './AppContext';
import type { Chat, Message, MultiLLMResponseSlot } from './AppContext';
import { useAuth } from './AuthContext';
import { useRagReindexStatus } from '../hooks/useRagReindexStatus';
import { getSettings, initSettings } from '../settings';
import {
  isValidSelectedModelPath,
  LAST_SELECTED_MODEL_PATH_STORAGE_KEY,
  MODEL_THINKING_MODE_STORAGE_KEY,
  ModelThinkingMode,
  resolveEnableThinkingByMode,
} from '../utils/modelThinking';
import { stripReasoningMarkers } from '../utils/reasoningSplit';
import { 
  showBrowserNotification,
  areNotificationsEnabled, 
  isNotificationSupported,
  requestNotificationPermission 
} from '../utils/browserNotifications';
import { incrementTabNotification } from '../utils/tabNotifications';
import { getMcpToolIdsForChat } from '../mcp/selectionStorage';
import { normalizeMcpToolCallList, normalizeMcpToolCallRecord } from '../mcp/utils/normalizeToolCall';
import { getArtifactsSettingsForChat } from '../utils/artifactsSelectionStorage';
import type { McpToolCallRecord } from '../mcp/types';
import {
  isCodingAllowMcpEnabled,
  isCodingBashApprovalEnabled,
  isCodingModeEnabled,
  isCodingPlanModeEnabled,
  isCodingReviewModeEnabled,
} from '../coding/selectionStorage';
import { resolveWorkspaceForChat } from '../coding/workspaceStorage';
import { getApprovedPlan, setApprovedPlan, setDraftPlan } from '../coding/planStorage';
import { extractSkillIds } from '../utils/skillMentions';
import { extractTagIds } from '../utils/tagMentions';
import { getActiveSkillIds } from '../utils/skillSelectionStorage';
import { getActiveKnowledgeBaseIds } from '../utils/knowledgeBaseSelectionStorage';
import { skillImpliesPresentation } from '../utils/messageArtifactsViewerStorage';
import { readAgentPresentationSkills } from '../utils/agentArtifactsEnabled';
import { getApiUrl } from '../config/api';
import { readSelectedImageGenPresetId } from '../utils/imageGenerationPresets';
import { isImageGenerationModeEnabled, isVideoGenerationModeEnabled } from '../imageGeneration/selectionStorage';
import {
  generationCompleteToastTitle,
  previewGenerationReply,
  shouldShowGenerationCompleteToast,
} from '../utils/generationCompleteToast';
import { resolveStreamStallLimitMs } from '../utils/streamStall';

const STREAM_STALL_CHECK_MS = 5_000;

function dispatchMcpToolActivity(
  record: McpToolCallRecord,
  phase: 'start' | 'end',
  chatId?: string | null,
) {
  window.dispatchEvent(
    new CustomEvent('astrachatMcpToolActivity', {
      detail: { record, phase, ...(chatId ? { chatId } : {}) },
    }),
  );
}

/** chatId — снять индикатор одного чата; без него — всех. */
function clearMcpToolActivity(chatId?: string | null) {
  window.dispatchEvent(
    new CustomEvent('astrachatMcpToolActivityClear', { detail: { chatId: chatId || null } }),
  );
}

function isMediaGenThinkingPayload(data: Record<string, unknown>): 'image' | 'video' | null {
  if (data.video_generation === true) return 'video';
  if (data.image_generation === true) return 'image';
  const msg = data.message;
  if (typeof msg === 'string') {
    if (/видео|video/i.test(msg)) return 'video';
    if (/изображен|comfyui/i.test(msg)) return 'image';
  }
  return null;
}

function mapServerInlineAttachments(raw: unknown): Message['inlineAttachments'] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const items = raw
    .filter((a): a is Record<string, unknown> => Boolean(a) && typeof a === 'object')
    .map((a) => {
      const rawType = a.contentType;
      const contentType =
        rawType === 'video' ? ('video' as const) : rawType === 'image' ? ('image' as const) : ('text' as const);
      const dataUri = a.data_uri ? String(a.data_uri) : undefined;
      const minioObject = a.minio_object ? String(a.minio_object) : undefined;
      const minioBucket = a.minio_bucket ? String(a.minio_bucket) : undefined;
      let preview: string | undefined;
      if ((contentType === 'image' || contentType === 'video') && dataUri) {
        preview = dataUri;
      } else if ((contentType === 'image' || contentType === 'video') && minioObject && minioBucket) {
        preview = getApiUrl(
          `/api/documents/inline-file?bucket=${encodeURIComponent(minioBucket)}&object=${encodeURIComponent(minioObject)}`,
        );
      }
      return {
        name: String(a.name || 'file'),
        contentType,
        ...(preview ? { preview } : {}),
        ...(typeof a.size === 'number' && a.size > 0 ? { size: a.size } : {}),
      };
    });
  return items.length > 0 ? items : undefined;
}

/** Лимит тела Socket.IO (inline-картинки в base64; дефолт engine.io ~1 МБ). */
const SOCKET_MAX_HTTP_BUFFER_BYTES = 52 * 1024 * 1024;

interface SocketContextType {
  socket: Socket | null;
  isConnected: boolean;
  isConnecting: boolean;
  sendMessage: (
    message: string,
    chatId: string,
    streaming?: boolean,
    overrideProjectId?: string | null,
    /** true — ответ только через multi_llm_*; chat_chunk/chat_complete игнорируются (иначе дубль сообщения) */
    expectMultiLlm?: boolean,
    /** Inline-вложения: текст и/или изображения, передаются напрямую без RAG */
    inlineData?: {
      inline_context?: string;
      inline_images?: string[];
      /** Метаданные для отображения в пузыре сообщения (не идут на бэкенд) */
      attachments_meta?: Array<{
        name: string;
        contentType: 'text' | 'image';
        preview?: string;
        minio_object?: string;
        minio_bucket?: string;
        size?: number;
        tokenEstimate?: number;
      }>;
      inline_attachments?: Array<{
        name: string;
        contentType: 'text' | 'image';
        minio_object?: string;
        minio_bucket?: string;
        size?: number;
      }>;
    },
  ) => void;
  regenerateResponse: (
    userMessage: string,
    assistantMessageId: string,
    chatId: string,
    alternativeResponses: string[],
    currentIndex: number,
    streaming?: boolean,
    userMessageId?: string,
  ) => void;
  /** Перегенерация одного столбца multi-LLM (тот же assistant message, без нового сообщения пользователя). */
  regenerateMultiLlmSlot: (
    userMessage: string,
    assistantMessageId: string,
    chatId: string,
    slotModel: string,
    streaming?: boolean,
    overrideProjectId?: string | null,
  ) => void;
  stopGeneration: () => void;
  reconnect: () => void;
  /** ID assistant-сообщения при перегенерации — для inline-индикатора «думает». */
  regeneratingAssistantId: string | null;
  onMultiLLMEvent?: (event: string, handler: (data: any) => void) => void;
  offMultiLLMEvent?: (event: string, handler: (data: any) => void) => void;
}

type PendingSendPayload = {
  message: string;
  chatId: string;
  streaming?: boolean;
  overrideProjectId?: string | null;
  expectMultiLlm?: boolean;
  inlineData?: {
    inline_context?: string;
    inline_images?: string[];
    attachments_meta?: Array<{
      name: string;
      contentType: 'text' | 'image';
      preview?: string;
      minio_object?: string;
      minio_bucket?: string;
      size?: number;
    }>;
  };
};

const SocketContext = createContext<SocketContextType | null>(null);

export function SocketProvider({ children }: { children: ReactNode }) {
  const { token, user } = useAuth();
  const [socket, setSocket] = useState<Socket | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);

  const { state: appState } = useAppContext();
  const {
    addMessage,
    updateMessage,
    patchMessageFields,
    setChatLoading,
    showNotification,
    showGenerationCompleteToast,
    updateChatTitle,
    getCurrentChat,
    getChatById,
    getProjectById,
  } = useAppActions();
  const viewingChatIdRef = useRef<string | null>(appState.currentChatId);
  viewingChatIdRef.current = appState.currentChatId;

  const maybeNotifyGenerationComplete = (
    chatId: string,
    rawReply: string,
    titleOverride?: string | null,
  ) => {
    if (!shouldShowGenerationCompleteToast(chatId, viewingChatIdRef.current)) return;
    const chat = getChatById(chatId);
    showGenerationCompleteToast({
      chatId,
      title: generationCompleteToastTitle(titleOverride || chat?.title),
      preview: previewGenerationReply(rawReply),
    });
  };
  /** Настройка «Потоковая генерация» из model_settings; явный аргумент перекрывает. */
  const resolveStreaming = (streaming?: boolean): boolean =>
    streaming !== undefined ? Boolean(streaming) : appState.modelSettings.streaming !== false;
  const {
    shouldBlockRagSend: shouldBlockRagSendForChat,
    blockMessage: ragReindexBlockMessage,
  } = useRagReindexStatus();

  const readUserRagStrategy = (): string => {
    const uid = String(user?.user_id || user?.username || '').trim().toLowerCase();
    const keyed = uid && typeof localStorage !== 'undefined'
      ? localStorage.getItem(`rag_strategy:${uid}`)
      : null;
    const legacy = typeof localStorage !== 'undefined' ? localStorage.getItem('rag_strategy') : null;
    return normalizeRagStrategy(keyed ?? legacy);
  };

  const isRagSendBlocked = (_chatId: string, _overrideProjectId?: string | null): boolean => {
    const blocked = shouldBlockRagSendForChat({
      libraryEnabled: false,
    });
    if (blocked) {
      showNotification('warning', ragReindexBlockMessage);
    }
    return blocked;
  };

  const currentMessageRef = useRef<string | null>(null);
  const currentChatIdRef = useRef<string | null>(null);
  const socketAuthTokenRef = useRef<string | null>(null);
  const activeRequestIdRef = useRef<string | null>(null);
  const connectingRef = useRef<boolean>(false);
  const tokenRef = useRef<string | null>(null);
  const socketRecreateIntentRef = useRef(false);
  const reconnectScheduleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSendRef = useRef<PendingSendPayload | null>(null);
  const hasEverConnectedRef = useRef<boolean>(false);
  tokenRef.current = token;

  const clearReconnectSchedule = () => {
    if (reconnectScheduleRef.current) {
      clearTimeout(reconnectScheduleRef.current);
      reconnectScheduleRef.current = null;
    }
  };
  // Флаг: генерация была остановлена — блокирует создание дублей из in-flight событий
  const isStoppedRef = useRef<boolean>(false);
  const thinkingTraceRef = useRef<string>('');
  // Накопленный текст ответа (без thinking) для корректного совмещения при стриминге
  const responseAccumulatedRef = useRef<string>('');
  /** Последний принятый stream_seq с бэкенда (отсекает опоздавшие чанки). */
  const lastStreamSeqRef = useRef<number>(0);
  const mcpToolCallsRef = useRef<McpToolCallRecord[]>([]);
  /** Последняя активность стрима (chunk/thinking). Для soft-unlock UI без kill бэкенда. */
  const lastStreamActivityAtRef = useRef<number>(0);
  /** Soft-unlock уже сработал для текущего запроса — не спамим toast. */
  const streamSoftUnlockedRef = useRef<boolean>(false);
  /** Нет чанков дольше этого — снимаем кнопку «Остановить», бэкенд не трогаем. */
  const STREAM_UI_STALL_MS = 8 * 60 * 1000;

  type StreamSession = {
    requestId: string;
    chatId: string;
    messageId: string | null;
    multiLLMMessageId: string | null;
    thinking: string;
    responseAccumulated: string;
    lastStreamSeq: number;
    expectMultiLlm: boolean;
    isStopped: boolean;
    multiLLMResponses: Map<string, MultiLLMResponseSlot>;
    expectedModelsCount: number;
    mcpToolCalls: McpToolCallRecord[];
    lastActivityAtMs: number;
    /** true после первого chunk/thinking — короткий idle-таймаут */
    receivedStreamData: boolean;
    /** Генерация картинки/видео (Comfy) — длинный stall без текстовых чанков */
    mediaGeneration: boolean;
    regeneration: {
      isRegenerating: boolean;
      assistantMessageId: string;
      alternativeResponses: string[];
      currentIndex: number;
    } | null;
    /** Подхвачена из снимка бэкенда (resume). */
    resumed?: boolean;
    /** Чат ещё не загружен (или сообщение пропало): события копим в сессии. */
    resumePending?: boolean;
    resumeStartedAtMs?: number;
    resumeRegenerateId?: string | null;
    /** Вопрос генерации: в другой вкладке, где чат уже открыт, его нет. */
    resumeUserMessage?: string;
    resumeUserMessageId?: string | null;
    agentUpdate?: Record<string, unknown> | null;
  };

  const streamSessionsRef = useRef<Map<string, StreamSession>>(new Map());
  /** Генерации, которые вкладка уже закрыла (готово / стоп / ошибка) - не подхватываем. */
  const finishedRequestIdsRef = useRef<Set<string>>(new Set());
  /** Уже спрошенные у бэкенда (resume_generations) - не спрашиваем на каждое событие. */
  const resumeAskedRef = useRef<Set<string>>(new Set());
  const socketRef = useRef<Socket | null>(null);
  // Обработчики сокета созданы один раз - свежие чаты читаем отсюда, а не из getChatById.
  const appStateRef = useRef(appState);
  appStateRef.current = appState;
  /** Свежий чат для обработчиков сокета: getChatById из замыкания момента создания сокета устаревает. */
  const getFreshChatById = (chatId: string): Chat | undefined => {
    const chats = appStateRef.current?.chats;
    if (Array.isArray(chats)) return chats.find((c) => c.id === chatId) as Chat | undefined;
    return getChatById(chatId) as Chat | undefined;
  };

  const markRequestFinished = (requestId: string | null | undefined) => {
    if (!requestId) return;
    const done = finishedRequestIdsRef.current;
    done.add(requestId);
    if (done.size > 300) {
      const oldest = done.values().next().value;
      if (oldest) done.delete(oldest);
    }
  };

  const touchStreamActivity = (requestId?: string | null, opts?: { streamData?: boolean }) => {
    const now = Date.now();
    lastStreamActivityAtRef.current = now;
    streamSoftUnlockedRef.current = false;
    const markData = Boolean(opts?.streamData);
    const rid = requestId || activeRequestIdRef.current;
    if (rid) {
      const session = streamSessionsRef.current.get(rid);
      if (session) {
        session.lastActivityAtMs = now;
        if (markData) session.receivedStreamData = true;
      }
    }
    const chatId = currentChatIdRef.current;
    if (!chatId) return;
    for (const session of Array.from(streamSessionsRef.current.values())) {
      if (session.chatId === chatId && !session.isStopped) {
        session.lastActivityAtMs = now;
        if (markData) session.receivedStreamData = true;
      }
    }
  };

  const persistActiveSession = (requestId: string | null | undefined) => {
    if (!requestId) return;
    const session = streamSessionsRef.current.get(requestId);
    if (!session) return;
    // chatId задаётся при createStreamSession и не перезаписывается UI-навигацией —
    // иначе параллельный стрим «переезжает» в другой чат.
    session.messageId = currentMessageRef.current;
    session.multiLLMMessageId = multiLLMMessageRef.current;
    session.thinking = thinkingTraceRef.current;
    session.responseAccumulated = responseAccumulatedRef.current;
    session.lastStreamSeq = lastStreamSeqRef.current;
    session.expectMultiLlm = expectMultiLlmResponseRef.current;
    session.isStopped = isStoppedRef.current;
    session.multiLLMResponses = multiLLMResponsesRef.current;
    session.expectedModelsCount = expectedModelsCountRef.current;
    session.mcpToolCalls = mcpToolCallsRef.current;
    session.regeneration = regenerationStateRef.current;
  };

  const activateSession = (session: StreamSession) => {
    currentChatIdRef.current = session.chatId;
    currentMessageRef.current = session.messageId;
    multiLLMMessageRef.current = session.multiLLMMessageId;
    thinkingTraceRef.current = session.thinking;
    responseAccumulatedRef.current = session.responseAccumulated;
    lastStreamSeqRef.current = session.lastStreamSeq || 0;
    expectMultiLlmResponseRef.current = session.expectMultiLlm;
    isStoppedRef.current = session.isStopped;
    multiLLMResponsesRef.current = session.multiLLMResponses;
    expectedModelsCountRef.current = session.expectedModelsCount;
    // Копия массива: иначе append в ref мутировал бы session до persist.
    mcpToolCallsRef.current = [...(session.mcpToolCalls || [])];
    regenerationStateRef.current = session.regeneration;
    activeRequestIdRef.current = session.requestId;
    if (session.regeneration?.isRegenerating) {
      setRegeneratingAssistantId(session.regeneration.assistantMessageId);
    }
  };

  const activateAnotherLiveSession = (exceptRequestId?: string | null) => {
    let next: StreamSession | null = null;
    for (const session of Array.from(streamSessionsRef.current.values())) {
      if (session.isStopped || session.resumePending) continue;
      if (exceptRequestId && session.requestId === exceptRequestId) continue;
      next = session;
      break;
    }
    if (next) {
      activateSession(next);
    } else {
      activeRequestIdRef.current = null;
    }
  };

  const createStreamSession = (
    requestId: string,
    chatId: string,
    partial?: Partial<Omit<StreamSession, 'requestId' | 'chatId'>>,
  ): StreamSession => {
    const session: StreamSession = {
      requestId,
      chatId,
      messageId: partial?.messageId ?? null,
      multiLLMMessageId: partial?.multiLLMMessageId ?? null,
      thinking: partial?.thinking ?? '',
      responseAccumulated: partial?.responseAccumulated ?? '',
      lastStreamSeq: partial?.lastStreamSeq ?? 0,
      expectMultiLlm: partial?.expectMultiLlm ?? false,
      isStopped: partial?.isStopped ?? false,
      multiLLMResponses: partial?.multiLLMResponses ?? new Map(),
      expectedModelsCount: partial?.expectedModelsCount ?? 0,
      mcpToolCalls: partial?.mcpToolCalls ?? [],
      lastActivityAtMs: partial?.lastActivityAtMs ?? Date.now(),
      receivedStreamData: partial?.receivedStreamData ?? false,
      mediaGeneration: partial?.mediaGeneration ?? false,
      regeneration: partial?.regeneration ?? null,
    };
    streamSessionsRef.current.set(requestId, session);
    return session;
  };

  const beginNewStreamSession = (
    requestId: string,
    chatId: string,
    partial?: Partial<Omit<StreamSession, 'requestId' | 'chatId'>>,
  ): StreamSession => {
    const prevRid = activeRequestIdRef.current;
    if (prevRid && prevRid !== requestId) {
      persistActiveSession(prevRid);
    }
    lastStreamActivityAtRef.current = Date.now();
    streamSoftUnlockedRef.current = false;
    return createStreamSession(requestId, chatId, partial);
  };

  const endStreamSession = (requestId: string | null | undefined) => {
    if (!requestId) return;
    streamSessionsRef.current.delete(requestId);
    markRequestFinished(requestId);
  };

  const resolveStreamSession = (data: any): StreamSession | null => {
    const rid = typeof data?.request_id === 'string' ? data.request_id.trim() : '';
    const cid = typeof data?.conversation_id === 'string' ? data.conversation_id.trim() : '';
    if (rid) {
      // Только по request_id: события приходят всем вкладкам пользователя, и
      // чужая генерация того же чата не должна писать в нашу сессию.
      return streamSessionsRef.current.get(rid) || null;
    }
    if (cid) {
      let latest: StreamSession | null = null;
      for (const session of Array.from(streamSessionsRef.current.values())) {
        if (session.chatId === cid && !session.isStopped) latest = session;
      }
      if (latest) return latest;
    }
    // Старый сервер без id: только если нет конкурирующих сессий.
    if (!rid && !cid && streamSessionsRef.current.size <= 1) {
      const only = streamSessionsRef.current.values().next().value as StreamSession | undefined;
      if (only) return only;
      if (currentChatIdRef.current && activeRequestIdRef.current) {
        return streamSessionsRef.current.get(activeRequestIdRef.current) || null;
      }
    }
    // Событие с чужим request_id / conversation_id при живых сессиях — отбрасываем.
    if ((rid || cid) && streamSessionsRef.current.size > 0) {
      return null;
    }
    return null;
  };

  const resolveMcpToolIds = (chatId: string): string[] => getMcpToolIdsForChat(chatId);

  const resolveArtifactsSettings = (chatId: string) => {
    const s = getArtifactsSettingsForChat(chatId);
    return {
      artifacts_enabled: s.artifacts_enabled,
      shadcn_enabled: s.shadcn_enabled,
      user_prompt_mode: s.user_prompt_mode,
    };
  };

  /** Mentions `$` + выбранные в меню «Инструменты → Skills» для этого чата. */
  const resolveSkillIds = (chatId: string, message: string): string[] => {
    const fromMention = extractSkillIds(message);
    let fromMenu = getActiveSkillIds(chatId);
    const agentIdRaw = typeof localStorage !== 'undefined' ? localStorage.getItem('active_agent_id') : null;
    if (agentIdRaw && !readAgentPresentationSkills()) {
      fromMenu = fromMenu.filter((id) => !skillImpliesPresentation(id));
    }
    if (!fromMention.length && !fromMenu.length) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const id of [...fromMenu, ...fromMention]) {
      const s = String(id || '').trim();
      if (s && !seen.has(s)) {
        seen.add(s);
        out.push(s);
      }
    }
    return out;
  };

  /** Mentions `#тег` → id тегов для вызова агентов на бэкенде. */
  const resolveTagIds = (message: string): number[] => extractTagIds(message);

  const normalizeRagStrategy = (raw: string | null): string => {
    const s = (raw || 'auto').trim().toLowerCase();
    if (s === 'reranking') return 'hybrid';
    if (s === 'standard') return 'vector';
    if (s === 'auto' || s === 'hybrid' || s === 'vector' || s === 'graph' || s === 'lexical') {
      return s;
    }
    return 'auto';
  };

  /**
   * Собирает итоговое содержимое сообщения из thinking + response для отображения.
   * Если есть только thinking — тег закрываем (как в GPB).
   */
  const buildCombinedContent = (thinking: string, response: string): string => {
    if (!thinking.trim()) return response;
    if (!response.trim()) return `<think>${thinking}</think>`;
    return `<think>${thinking}</think>\n\n${response}`;
  };

  const resolveEnableThinking = (): boolean => {
    const rawMode = (localStorage.getItem(MODEL_THINKING_MODE_STORAGE_KEY) || 'fast') as ModelThinkingMode;
    const mode: ModelThinkingMode =
      rawMode === 'thinking' || rawMode === 'auto' || rawMode === 'fast' ? rawMode : 'fast';
    const modelPath = localStorage.getItem(LAST_SELECTED_MODEL_PATH_STORAGE_KEY);
    return resolveEnableThinkingByMode(mode, modelPath);
  };

  /** Модель из селектора UI — бэкенд не должен гадать по RAM llm-svc. */
  const resolveChatModelPath = (): string | undefined => {
    const path = (localStorage.getItem(LAST_SELECTED_MODEL_PATH_STORAGE_KEY) || '').trim();
    return isValidSelectedModelPath(path) ? path : undefined;
  };
  
  // Ref для отслеживания режима перегенерации
  const regenerationStateRef = useRef<{
    isRegenerating: boolean;
    assistantMessageId: string;
    alternativeResponses: string[];
    currentIndex: number;
  } | null>(null);
  const [regeneratingAssistantId, setRegeneratingAssistantId] = useState<string | null>(null);

  const resolveRegenAssistantMessageId = (): string | null =>
    currentMessageRef.current || regenerationStateRef.current?.assistantMessageId || null;

  const clearRegenerationUi = () => {
    regenerationStateRef.current = null;
    setRegeneratingAssistantId(null);
  };

  const resetStreamingRefs = () => {
    if (currentChatIdRef.current) {
      setChatLoading(currentChatIdRef.current, false);
    }
    for (const session of Array.from(streamSessionsRef.current.values())) {
      if (session.chatId) setChatLoading(session.chatId, false);
    }
    streamSessionsRef.current.clear();
    isStoppedRef.current = true;
    expectMultiLlmResponseRef.current = false;
    clearRegenerationUi();
    thinkingTraceRef.current = '';
    responseAccumulatedRef.current = '';
    lastStreamSeqRef.current = 0;

    if (currentChatIdRef.current && currentMessageRef.current) {
      updateMessage(currentChatIdRef.current, currentMessageRef.current, undefined, false);
    }

    if (currentChatIdRef.current && multiLLMMessageRef.current) {
      updateMessage(currentChatIdRef.current, multiLLMMessageRef.current, undefined, false);
    }

    currentMessageRef.current = null;
    multiLLMMessageRef.current = null;
    multiLLMResponsesRef.current.clear();
    expectedModelsCountRef.current = 0;
  };

  const forceReconnect = async () => {
    if (!tokenRef.current) return;

    clearReconnectSchedule();
    socketRecreateIntentRef.current = true;
    connectingRef.current = false;

    setSocket((current) => {
      if (current) {
        current.io.off('reconnect');
        current.removeAllListeners();
        current.disconnect();
      }
      return null;
    });
    setIsConnected(false);
    setIsConnecting(true);

    await connectSocket();
  };

  const scheduleReconnect = (delayMs = 1000) => {
    clearReconnectSchedule();
    if (!tokenRef.current) return;
    reconnectScheduleRef.current = setTimeout(() => {
      reconnectScheduleRef.current = null;
      if (!tokenRef.current || connectingRef.current) return;
      void forceReconnect().catch((error) => {
        console.error('Не удалось переподключить WebSocket:', error);
        scheduleReconnect(Math.min(delayMs * 2, 10000));
      });
    }, delayMs);
  };

  const connectSocket = async () => {
    if (connectingRef.current) {
      return;
    }
    if (!tokenRef.current) {
      setIsConnecting(false);
      return;
    }
    connectingRef.current = true;

    // Устанавливаем флаг подключения
    setIsConnecting(true);
    
    // Гарантируем инициализацию конфигурации перед использованием getSettings().
    // Иначе при первом логине можно попасть в гонку: сокет стартует раньше загрузки config.yml.
    let settings;
    try {
      await initSettings();
      settings = getSettings();
    } catch (error) {
      console.error('Не удалось загрузить настройки для WebSocket:', error);
      setIsConnecting(false);
      connectingRef.current = false;
      // Повторяем подключение автоматически, чтобы не требовать ручной перезагрузки страницы.
      window.setTimeout(() => {
        connectSocket().catch((connectError) => {
          console.error('Повторная попытка подключения WebSocket завершилась ошибкой:', connectError);
        });
      }, 1000);
      return;
    }
    
    // Получаем настройки WebSocket из settings
    const wsConfig = settings.websocket;
    
    // Socket.IO ожидает HTTP/HTTPS URL, а не ws:// URL
    // Преобразуем ws:// обратно в http:// для Socket.IO
    let socketUrl = wsConfig.baseUrl;
    if (socketUrl.startsWith('ws://')) {
      socketUrl = socketUrl.replace('ws://', 'http://');
    } else if (socketUrl.startsWith('wss://')) {
      socketUrl = socketUrl.replace('wss://', 'https://');
    }
    
    // Логируем URL для отладки
    console.log('Socket.IO подключение к:', socketUrl);
    
    socketAuthTokenRef.current = tokenRef.current;

    const newSocket = io(socketUrl, {
      transports: ['websocket', 'polling'], // Добавляем fallback на polling
      autoConnect: false,
      timeout: wsConfig.timeout,
      reconnectionDelay: wsConfig.reconnectionDelay,
      reconnectionDelayMax: wsConfig.reconnectionDelayMax,
      reconnectionAttempts: wsConfig.reconnectionAttempts,
      forceNew: true, // Принудительно создаем новое соединение
      withCredentials: true,
      auth: {
        token: tokenRef.current,
      },
    });

    // engine.io ManagerOptions; в typings socket.io-client 4.x поле не объявлено
    Object.assign(newSocket.io.opts, { maxHttpBufferSize: SOCKET_MAX_HTTP_BUFFER_BYTES });

    newSocket.io.on('reconnect', () => {
      clearReconnectSchedule();
      setIsConnected(true);
      setIsConnecting(false);
      connectingRef.current = false;
    });

    // Подключение
    newSocket.on('connect', () => {
      clearReconnectSchedule();
      setIsConnected(true);
      setIsConnecting(false);
      connectingRef.current = false;
      const wasConnectedBefore = hasEverConnectedRef.current;
      hasEverConnectedRef.current = true;
      showNotification(
        'success',
        wasConnectedBefore ? 'Соединение восстановлено' : 'Соединение с сервером установлено',
      );
      // Генерации, которые идут на бэкенде (после F5, из другой вкладки, за
      // время обрыва), - подхватить: ответ generation_resume.
      newSocket.emit('resume_generations', {});
    });

    // Отключение
    newSocket.on('disconnect', (reason) => {
      setIsConnected(false);
      const isIntentionalClientDisconnect = reason === 'io client disconnect';
      const isRecreate = socketRecreateIntentRef.current;
      if (isRecreate) {
        socketRecreateIntentRef.current = false;
      }
      const shouldNotifyDisconnect =
        hasEverConnectedRef.current && !isIntentionalClientDisconnect && !isRecreate;
      const shouldKeepConnecting = Boolean(tokenRef.current) && (!isIntentionalClientDisconnect || isRecreate);
      setIsConnecting(shouldKeepConnecting);
      if (shouldNotifyDisconnect) {
        showNotification('warning', 'Соединение с сервером потеряно. Переподключаемся...');
      }
      if (shouldKeepConnecting && !isRecreate) {
        scheduleReconnect(1500);
      }
    });

    // Ошибки подключения
    newSocket.on('connect_error', (error: any) => {
      setIsConnected(false);
      setIsConnecting(Boolean(tokenRef.current));
      connectingRef.current = false;
      if (hasEverConnectedRef.current && error.message && !error.message.includes('xhr poll error')) {
        showNotification('error', `Ошибка подключения: ${error.message || 'Неизвестная ошибка'}`);
      }
      scheduleReconnect(hasEverConnectedRef.current ? 2000 : 1500);
    });

    newSocket.io.on('reconnect_failed', () => {
      connectingRef.current = false;
      setIsConnected(false);
      setIsConnecting(Boolean(tokenRef.current));
      scheduleReconnect(1000);
    });

    // Обработка событий Socket.IO
    newSocket.on('chat_agent_update', (data) => {
      handleServerMessage({ type: 'agent_update', ...data });
    });

    newSocket.on('chat_thinking', (data) => {
      
      handleServerMessage({ type: 'thinking', ...data });
    });

    newSocket.on('chat_chunk', (data) => {
      handleServerMessage({ type: 'chunk', ...data });
    });

    newSocket.on('chat_complete', (data) => {
      
      handleServerMessage({ type: 'complete', ...data });
    });

    newSocket.on('chat_error', (data) => {
      handleServerMessage({ type: 'error', ...data });
    });

    newSocket.on('chat_info', (data) => {
      // Мягкое уведомление от backend (например, «идёт переиндексация»),
      // НЕ трогает состояние стрима/загрузки.
      if (data && typeof data.message === 'string' && data.message) {
        showNotification('warning', data.message);
      }
    });

    newSocket.on('generation_stopped', (data) => {
      window.dispatchEvent(
        new CustomEvent('astrachatCodingProgress', { detail: { active: false } }),
      );
      handleServerMessage({ type: 'stopped', ...data });
    });

    // Обработка событий для режима multi-llm
    newSocket.on('multi_llm_start', (data) => {
      handleServerMessage({ type: 'multi_llm_start', ...data });
    });

    newSocket.on('multi_llm_chunk', (data) => {
      handleServerMessage({ type: 'multi_llm_chunk', ...data });
    });

    newSocket.on('multi_llm_complete', (data) => {
      handleServerMessage({ type: 'multi_llm_complete', ...data });
    });

    newSocket.on('chat_mcp_event', (data, ack) => {
      const finish = () => {
        if (typeof ack === 'function') ack();
      };
      const et = data?.type;
      // Игнорируем служебные coding-события (agent_step/content_delta и т.п.) —
      // иначе UI рисует «Выполняется tool…» с пустым Input {}.
      if (et && et !== 'mcp_tool_start' && et !== 'mcp_tool_end' && et !== 'mcp_tool_plan') {
        finish();
        return;
      }
      try {
        handleServerMessage({ ...data, type: 'mcp_event', mcp_event_type: data.type });
      } finally {
        // Ack после flushSync старта: сервер не начинает tool, пока шаг не в DOM.
        finish();
      }
    });

    newSocket.on('chat_coding_event', (data) => {
      // mcp_tool_start/end уже уходят в UI через chat_mcp_event (handlers дублируют канал).
      // Повторный handleServerMessage давал «2× ls» без call_id. Здесь только coding UX.
      if (data?.type === 'mcp_tool_start' || data?.type === 'mcp_tool_end') {
        if (data?.type === 'mcp_tool_end' && data?.server_id === 'coding' && data?.success !== false) {
          const tool = String(data.tool || '');
          const mutating = tool === 'write_file' || tool === 'edit_file' || tool === 'apply_patch' || tool === 'delete_file';
          if (mutating) {
            const mutationPaths = Array.isArray(data?.mutation?.paths)
              ? data.mutation.paths.map((p: unknown) => String(p || '').trim()).filter(Boolean)
              : [];
            const argPath =
              data?.arguments && typeof data.arguments.path === 'string'
                ? String(data.arguments.path).trim()
                : '';
            const path = mutationPaths[0] || argPath;
            const ws = data?.workspace ? String(data.workspace).trim() : '';
            if (ws || path) {
              window.dispatchEvent(
                new CustomEvent('astrachatCodingFsChanged', {
                  detail: {
                    workspace: ws || undefined,
                    path: path || undefined,
                    paths: mutationPaths.length ? mutationPaths : path ? [path] : [],
                    created: Boolean(data?.mutation?.created),
                    staged: Boolean(data?.mutation?.staged),
                  },
                }),
              );
              if (ws) {
                window.dispatchEvent(
                  new CustomEvent('astrachatCodingOpenBrowser', {
                    detail: { workspace: ws, path: path || undefined, filePath: path || undefined },
                  }),
                );
              }
            }
          }
        }
        return;
      }
      if (data?.type === 'file_change' && data?.path) {
        window.dispatchEvent(
          new CustomEvent('astrachatCodingFileChange', {
            detail: {
              workspace: String(data.workspace || ''),
              path: String(data.path),
              action: String(data.action || data.tool || 'write'),
              created: Boolean(data.created),
              changed: data.changed !== false,
              staged: Boolean(data.staged),
              content: data.content == null ? null : String(data.content),
              oldContent: data.old_content == null ? null : String(data.old_content),
              diff: data.diff == null ? null : String(data.diff),
              timestamp: typeof data.timestamp === 'number' ? data.timestamp * 1000 : Date.now(),
            },
          }),
        );
        return;
      }
      if (data?.type === 'pending_change' && data?.path) {
        window.dispatchEvent(
          new CustomEvent('astrachatCodingPendingChange', {
            detail: {
              workspace: String(data.workspace || ''),
              path: String(data.path),
              action: String(data.action || 'write'),
              content: data.content == null ? null : String(data.content),
              oldContent: data.old_content == null ? null : String(data.old_content),
              diff: data.diff == null ? null : String(data.diff),
              timestamp: typeof data.timestamp === 'number' ? data.timestamp * 1000 : Date.now(),
            },
          }),
        );
        return;
      }
      if (data?.type === 'bash_approval' && data?.approval_id && data?.command) {
        window.dispatchEvent(
          new CustomEvent('astrachatCodingBashApproval', {
            detail: {
              approvalId: String(data.approval_id),
              command: String(data.command),
              workspace: data.workspace ? String(data.workspace) : undefined,
              chatId: data.chat_id || data.conversation_id || currentChatIdRef.current,
            },
          }),
        );
        return;
      }
      if (data?.type === 'bash_approval_ack' || data?.type === 'bash_approval_timeout') {
        window.dispatchEvent(
          new CustomEvent('astrachatCodingBashApprovalDone', {
            detail: { approvalId: String(data.approval_id || '') },
          }),
        );
        if (data?.type === 'bash_approval_timeout') {
          showNotification('warning', 'Coding: timeout ожидания approve для bash');
        }
        return;
      }
      if (data?.type === 'plan_update' && data.plan) {
        const chatId = currentChatIdRef.current;
        setApprovedPlan(chatId, String(data.plan));
        setDraftPlan(chatId, String(data.plan));
        return;
      }
      if (data?.type === 'llm_wait' || data?.type === 'agent_step') {
        const msg = String(data.message || '').trim();
        if (msg || data?.type === 'llm_wait') {
          window.dispatchEvent(
            new CustomEvent('astrachatCodingProgress', {
              detail: {
                active: true,
                message: msg || 'Ждём ответ модели…',
                round: typeof data.round === 'number' ? data.round : undefined,
                elapsedSec: typeof data.elapsed_sec === 'number' ? data.elapsed_sec : 0,
                heartbeat: typeof data.heartbeat === 'number' ? data.heartbeat : 0,
                phase: 'llm_wait',
              },
            }),
          );
        }
        return;
      }
      if (data?.type === 'llm_wait_done') {
        window.dispatchEvent(
          new CustomEvent('astrachatCodingProgress', {
            detail: {
              active: true,
              message: String(data.message || 'Модель ответила').trim(),
              round: typeof data.round === 'number' ? data.round : undefined,
              phase: 'tools',
            },
          }),
        );
        return;
      }
      if (data?.type === 'content_delta' && data.delta) {
        const chatId = currentChatIdRef.current;
        if (!chatId || !currentMessageRef.current) return;
        responseAccumulatedRef.current = (responseAccumulatedRef.current || '') + String(data.delta);
        handleServerMessage({
          type: 'chunk',
          chunk: String(data.delta),
          accumulated: responseAccumulatedRef.current,
        });
        return;
      }
      if (data?.type === 'loop_breaker_triggered') {
        showNotification('warning', `Coding agent: loop-breaker — ${data.reason || 'повтор без прогресса'}`);
      }
    });

    newSocket.on('generation_resume', (data) => {
      handleGenerationResume(data);
    });

    const onBashApprovalRespond = (ev: Event) => {
      const detail = (ev as CustomEvent).detail || {};
      const approvalId = String(detail.approval_id || detail.approvalId || '').trim();
      const decision = String(detail.decision || '').trim();
      if (!approvalId || !decision) return;
      newSocket.emit('coding_bash_approval', {
        approval_id: approvalId,
        decision,
        conversation_id: currentChatIdRef.current || undefined,
      });
    };
    window.addEventListener('astrachatCodingBashApprovalRespond', onBashApprovalRespond as EventListener);
    newSocket.on('disconnect', () => {
      window.removeEventListener(
        'astrachatCodingBashApprovalRespond',
        onBashApprovalRespond as EventListener,
      );
    });

    socketRef.current = newSocket;
    setSocket(newSocket);
    
    newSocket.connect();
    
  };

  // Реф для хранения multi-llm сообщения
  const multiLLMMessageRef = useRef<string | null>(null);
  const multiLLMResponsesRef = useRef<Map<string, MultiLLMResponseSlot>>(new Map());
  const expectedModelsCountRef = useRef<number>(0); // Количество моделей, от которых ожидаем ответы
  /** Активен запрос multi-LLM с чата — блокирует обработку chat_chunk/chat_complete от старого tool-context и т.п. */
  const expectMultiLlmResponseRef = useRef<boolean>(false);

  /** Текст слота как на экране (учёт alternativeResponses / currentResponseIndex). */
  const multiSlotDisplayText = (slot: MultiLLMResponseSlot): string => {
    if (slot.alternativeResponses?.length && slot.currentResponseIndex !== undefined) {
      const i = slot.currentResponseIndex;
      if (i >= 0 && i < slot.alternativeResponses.length) return slot.alternativeResponses[i] ?? '';
    }
    return slot.content;
  };

  /** Сохраняем alternativeResponses и индекс при стриминге multi-LLM. */
  const mergeMultiLlmSocketPayload = (
    chatId: string,
    messageId: string,
    incoming: MultiLLMResponseSlot[],
  ): MultiLLMResponseSlot[] => {
    const chat = getFreshChatById(chatId) as Chat | undefined;
    const msg = chat?.messages.find((m) => m.id === messageId);
    const prev = msg?.multiLLMResponses ?? [];
    const now = Date.now();
    if (prev.length === 0) {
      return incoming.map((r) => ({
        ...r,
        generationStartedAtMs: r.generationStartedAtMs || (r.isStreaming ? now : undefined),
        generationDurationSec:
          r.generationDurationSec ??
          (!r.isStreaming && r.generationStartedAtMs
            ? Math.max(1, Math.round((now - r.generationStartedAtMs) / 1000))
            : undefined),
      }));
    }
    const incomingByModel = new Map(incoming.map((r) => [r.model, r]));
    const order = prev.map((p) => p.model);
    for (const m of Array.from(incomingByModel.keys())) {
      if (!order.includes(m)) order.push(m);
    }
    return order.map((model) => {
      const inc = incomingByModel.get(model);
      const p = prev.find((x) => x.model === model);
      if (!inc && p) return p;
      if (!inc) return p!;
      const startedAt =
        p?.generationStartedAtMs ||
        inc.generationStartedAtMs ||
        (inc.isStreaming || p?.isStreaming ? now : undefined);
      const finished =
        p?.isStreaming && !inc.isStreaming
          ? Math.max(1, Math.round((now - (startedAt || now)) / 1000))
          : inc.generationDurationSec ?? p?.generationDurationSec;
      if (!p) {
        return {
          ...inc,
          generationStartedAtMs: startedAt,
          generationDurationSec: finished,
        };
      }
      const hasAlts =
        Array.isArray(p.alternativeResponses) &&
        p.alternativeResponses.length > 0 &&
        p.currentResponseIndex !== undefined &&
        p.currentResponseIndex >= 0;
      if (hasAlts) {
        const ci = p.currentResponseIndex!;
        const alts = [...p.alternativeResponses!];
        if (ci < alts.length) alts[ci] = inc.content;
        return {
          ...p,
          ...inc,
          alternativeResponses: alts,
          content: inc.content,
          currentResponseIndex: p.currentResponseIndex,
          generationStartedAtMs: startedAt,
          generationDurationSec: finished,
        };
      }
      return {
        ...p,
        ...inc,
        alternativeResponses: p.alternativeResponses,
        currentResponseIndex: p.currentResponseIndex,
        generationStartedAtMs: startedAt,
        generationDurationSec: finished,
      };
    });
  };

  /** chat_mcp_event (живое или из снимка) -> запись вызова инструмента. */
  const mcpRecordFromEvent = (data: any, eventType: 'mcp_tool_start' | 'mcp_tool_end'): McpToolCallRecord =>
    normalizeMcpToolCallRecord({ ...(data || {}), type: eventType } as Record<string, unknown>);

  /** chat_agent_update → шаг цепочки для подписи у ответа. */
  const chainAgentFromEvent = (data: any) => ({
    agentId: Number.isFinite(Number(data?.agent_id)) ? Number(data.agent_id) : null,
    agentName:
      typeof data?.agent_name === 'string' && data.agent_name.trim() ? data.agent_name.trim() : 'Агент',
    index: Number(data?.index) || 0,
    total: Number(data?.total) || 1,
    hideSequential: Boolean(data?.hide_sequential),
    isLast: Boolean(data?.is_last),
  });

  const sameMcpRecord = (a: McpToolCallRecord, b: McpToolCallRecord) =>
    Boolean(a.call_id) && a.call_id === b.call_id && a.type === b.type;

  /**
   * Событие генерации, которой у вкладки нет: страницу обновили, генерацию
   * начали в другой вкладке или сокет переподключился. Спрашиваем у бэкенда
   * снимок (generation_resume) - один раз на request_id.
   */
  const askResume = (data: any) => {
    const rid = typeof data?.request_id === 'string' ? data.request_id.trim() : '';
    if (!rid || finishedRequestIdsRef.current.has(rid) || resumeAskedRef.current.has(rid)) return;
    resumeAskedRef.current.add(rid);
    socketRef.current?.emit('resume_generations', { request_id: rid });
  };

  /** Сессия ждёт загрузки чата: события копим в ней, на экран - при attachPendingSessions. */
  const applyToPendingSession = (session: StreamSession, data: any) => {
    switch (data.type) {
      case 'chunk': {
        const seq = typeof data.stream_seq === 'number' ? data.stream_seq : null;
        if (seq != null && seq <= session.lastStreamSeq) break;
        if (seq != null) session.lastStreamSeq = seq;
        if (typeof data.accumulated === 'string') session.responseAccumulated = data.accumulated;
        else if (typeof data.chunk === 'string') session.responseAccumulated += data.chunk;
        touchStreamActivity(session.requestId, { streamData: true });
        break;
      }
      case 'thinking':
        if (typeof data.accumulated === 'string' && data.accumulated) session.thinking = data.accumulated;
        else if (typeof data.chunk === 'string') session.thinking += data.chunk;
        touchStreamActivity(session.requestId, { streamData: true });
        break;
      case 'mcp_event': {
        // Превью-план (mcp_tool_plan) не сохраняем — в UI только реальные start/end.
        if (data.mcp_event_type === 'mcp_tool_plan') break;
        if (
          data.mcp_event_type &&
          data.mcp_event_type !== 'mcp_tool_start' &&
          data.mcp_event_type !== 'mcp_tool_end'
        ) {
          break;
        }
        const rec = mcpRecordFromEvent(
          data,
          data.mcp_event_type === 'mcp_tool_end' ? 'mcp_tool_end' : 'mcp_tool_start',
        );
        if (!session.mcpToolCalls.some((r) => sameMcpRecord(r, rec))) {
          session.mcpToolCalls = [...session.mcpToolCalls, rec];
        }
        touchStreamActivity(session.requestId);
        break;
      }
      case 'agent_update':
        session.agentUpdate = data;
        touchStreamActivity(session.requestId);
        break;
      case 'complete':
      case 'error':
      case 'stopped':
        // Чат так и не открыли - готовый ответ он возьмёт из базы при загрузке.
        endStreamSession(session.requestId);
        break;
      default:
        break;
    }
  };

  /** Подхваченные генерации - в чат, когда его сообщения загружены. */
  const attachPendingSessions = () => {
    for (const session of Array.from(streamSessionsRef.current.values())) {
      if (!session.resumed) continue;
      const chat = appStateRef.current.chats.find((c) => c.id === session.chatId);
      if (!chat || chat.messagesUnloaded || chat.messages.length === 0) continue;
      // Сообщения чата заменили серверными (загрузка списка после F5) - наш
      // ответ пропал: ставим заново с тем, что уже накоплено в сессии.
      if (!session.resumePending) {
        if (!session.messageId || chat.messages.some((m) => m.id === session.messageId)) continue;
        session.resumePending = true;
      }
      const combined = buildCombinedContent(session.thinking, session.responseAccumulated);
      const startedAt = session.resumeStartedAtMs || Date.now();
      const calls = session.mcpToolCalls.length ? [...session.mcpToolCalls] : undefined;
      const regenMsg = session.resumeRegenerateId
        ? chat.messages.find((m) => m.id === session.resumeRegenerateId)
        : undefined;
      let messageId: string;
      if (regenMsg) {
        // Перегенерация: новый вариант - последним, как при обычной.
        const alts = regenMsg.alternativeResponses?.length
          ? [...regenMsg.alternativeResponses]
          : [regenMsg.content];
        const index = alts.length;
        alts.push(combined);
        session.regeneration = {
          isRegenerating: true,
          assistantMessageId: regenMsg.id,
          alternativeResponses: alts,
          currentIndex: index,
        };
        messageId = regenMsg.id;
        updateMessage(chat.id, messageId, combined, true, undefined, alts, index, undefined, undefined, calls);
        patchMessageFields(chat.id, messageId, {
          generationStartedAtMs: startedAt,
          generationDurationSec: undefined,
        });
      } else {
        // Генерацию начали в другой вкладке: вопроса в этом чате ещё нет (после
        // F5 он уже пришёл из базы с тем же id).
        const question = session.resumeUserMessage;
        if (
          question &&
          session.resumeUserMessageId &&
          !chat.messages.some((m) => m.id === session.resumeUserMessageId)
        ) {
          addMessage(chat.id, {
            role: 'user',
            content: question,
            timestamp: new Date(startedAt).toISOString(),
          });
          session.resumeUserMessage = undefined;
        }
        messageId = addMessage(chat.id, {
          role: 'assistant',
          content: combined,
          timestamp: new Date(startedAt).toISOString(),
          // Resume = живая генерация: всегда streaming, иначе после F5 нет
          // «думает…» / stop / привязки чанков (loadingChatIds одних недостаточно
          // для lastStreamingAssistant и части UI).
          isStreaming: true,
          generationStartedAtMs: startedAt,
          ...(calls ? { mcpToolCalls: calls } : {}),
        });
      }
      if (session.agentUpdate) {
        patchMessageFields(chat.id, messageId, { chainCurrentAgent: chainAgentFromEvent(session.agentUpdate) });
      }
      session.messageId = messageId;
      session.resumePending = false;
      setChatLoading(chat.id, true);
      touchStreamActivity(session.requestId, {
        streamData: Boolean(session.responseAccumulated || session.thinking),
      });
      // Живой индикатор: вызовы, которые ещё идут (start без end).
      for (const rec of session.mcpToolCalls) {
        if (rec.type !== 'mcp_tool_start') continue;
        const ended = session.mcpToolCalls.some(
          (r) => r.type === 'mcp_tool_end' && r.call_id && r.call_id === rec.call_id,
        );
        if (!ended) dispatchMcpToolActivity(rec, 'start', chat.id);
      }
      // eslint-disable-next-line no-console
      console.info('[resume] генерация подхвачена', {
        requestId: session.requestId,
        chatId: chat.id,
        textLen: session.responseAccumulated.length,
        toolEvents: session.mcpToolCalls.length,
      });
    }
  };

  /** Ответ на resume_generations: снимки идущих генераций пользователя. */
  const handleGenerationResume = (data: any) => {
    const gens: any[] = Array.isArray(data?.generations) ? data.generations : [];
    const asked = typeof data?.request_id === 'string' ? data.request_id : '';
    if (asked && !gens.some((g) => g?.request_id === asked)) {
      // Спрашивали про конкретную - её уже нет (закончилась или чужая).
      markRequestFinished(asked);
    }
    for (const g of gens) {
      const rid = String(g?.request_id || '');
      const cid = String(g?.conversation_id || '');
      if (!rid || !cid || finishedRequestIdsRef.current.has(rid)) continue;
      const records: McpToolCallRecord[] = (Array.isArray(g.mcp_events) ? g.mcp_events : []).map(
        (ev: any) => mcpRecordFromEvent(ev, ev?.type === 'mcp_tool_end' ? 'mcp_tool_end' : 'mcp_tool_start'),
      );
      const acc = typeof g.accumulated === 'string' ? g.accumulated : '';
      const thinking = typeof g.thinking === 'string' ? g.thinking : '';
      const seq = typeof g.stream_seq === 'number' ? g.stream_seq : 0;
      const existing = streamSessionsRef.current.get(rid);
      if (existing) {
        // Своя генерация, сокет переподключился: то, что пришло за обрыв, - из снимка.
        const missing = records.filter((r) => !existing.mcpToolCalls.some((x) => sameMcpRecord(x, r)));
        const textGrew = seq > existing.lastStreamSeq && acc.length > 0;
        if (textGrew) {
          existing.responseAccumulated = acc;
          existing.lastStreamSeq = seq;
        }
        if (thinking.length > existing.thinking.length) existing.thinking = thinking;
        if (missing.length) existing.mcpToolCalls = [...existing.mcpToolCalls, ...missing];
        if (textGrew || missing.length) {
          existing.lastActivityAtMs = Date.now();
          if (textGrew) existing.receivedStreamData = true;
        }
        if (!existing.resumePending && existing.messageId && (textGrew || missing.length)) {
          updateMessage(
            existing.chatId,
            existing.messageId,
            existing.regeneration?.isRegenerating
              ? undefined
              : buildCombinedContent(existing.thinking, existing.responseAccumulated),
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            [...existing.mcpToolCalls],
          );
        }
        continue;
      }
      const session = createStreamSession(rid, cid, {
        thinking,
        responseAccumulated: acc,
        lastStreamSeq: seq,
        mcpToolCalls: records,
        receivedStreamData: acc.length > 0 || thinking.length > 0,
      });
      session.resumed = true;
      session.resumePending = true;
      session.resumeStartedAtMs =
        typeof g.started_at === 'number' && g.started_at > 0 ? Math.round(g.started_at * 1000) : Date.now();
      session.resumeRegenerateId = g.regenerate ? String(g.assistant_message_id || '') || null : null;
      session.resumeUserMessage = !g.regenerate && typeof g.user_message === 'string' ? g.user_message : undefined;
      session.resumeUserMessageId = g.user_message_id ? String(g.user_message_id) : null;
      session.agentUpdate = g.agent_update && typeof g.agent_update === 'object' ? g.agent_update : null;
    }
    attachPendingSessions();
  };

  const handleServerMessage = (data: any) => {
    const routedSession = resolveStreamSession(data);
    const hasStreamIds =
      (typeof data?.request_id === 'string' && data.request_id.trim()) ||
      (typeof data?.conversation_id === 'string' && data.conversation_id.trim());
    if (hasStreamIds && !routedSession) {
      // Генерации нет у вкладки: чужого чата/запроса в активный UI не пишем.
      // Незнакомую (после F5, из другой вкладки) - спросим снимок.
      askResume(data);
      return;
    }
    if (routedSession?.resumePending) {
      applyToPendingSession(routedSession, data);
      return;
    }
    if (routedSession) {
      activateSession(routedSession);
    }

    switch (data.type) {
      case 'agent_update':
        {
          touchStreamActivity(routedSession?.requestId || activeRequestIdRef.current);
          if (!currentChatIdRef.current) break;
          const current = chainAgentFromEvent(data);
          const targetId =
            currentMessageRef.current
            || getFreshChatById(currentChatIdRef.current)?.messages.slice().reverse().find(
              (m: Message) => m.role === 'assistant',
            )?.id;
          if (targetId) {
            if (!currentMessageRef.current) currentMessageRef.current = targetId;
            patchMessageFields(currentChatIdRef.current, targetId, { chainCurrentAgent: current });
          }
        }
        persistActiveSession(activeRequestIdRef.current || routedSession?.requestId);
        break;

      case 'thinking':
        {
          const mediaKind = isMediaGenThinkingPayload(data);
          const thinkRid = routedSession?.requestId || activeRequestIdRef.current;
          if (mediaKind && thinkRid) {
            const mediaSession = streamSessionsRef.current.get(thinkRid);
            if (mediaSession) mediaSession.mediaGeneration = true;
          }
          // Для Comfy не ставим receivedStreamData — иначе сработает короткий 2‑мин stall.
          touchStreamActivity(thinkRid, { streamData: !mediaKind });
          if (
            mediaKind &&
            currentChatIdRef.current &&
            !isStoppedRef.current &&
            !expectMultiLlmResponseRef.current
          ) {
            const chatId = currentChatIdRef.current;
            if (currentMessageRef.current) {
              updateMessage(
                chatId,
                currentMessageRef.current,
                '',
                true,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                mediaKind === 'image',
                undefined,
                undefined,
                mediaKind === 'video',
              );
            } else {
              const messageId = addMessage(chatId, {
                role: 'assistant',
                content: '',
                timestamp: new Date().toISOString(),
                isStreaming: true,
                ...(mediaKind === 'image' ? { isImageGenerating: true } : { isVideoGenerating: true }),
                generationStartedAtMs: Date.now(),
              });
              currentMessageRef.current = messageId;
            }
            persistActiveSession(activeRequestIdRef.current || routedSession?.requestId);
            break;
          }

          const accumulated = typeof data?.accumulated === 'string' ? data.accumulated : '';
          const chunk = typeof data?.chunk === 'string' ? data.chunk : '';
          const thought = typeof data?.thinking === 'string' ? data.thinking : '';
          if (accumulated) {
            thinkingTraceRef.current = accumulated;
          } else if (thought || chunk) {
            thinkingTraceRef.current += thought || chunk;
          }

          // Обновляем сообщение в реальном времени, чтобы блок рассуждений
          // отображался по мере поступления, а не только после chat_complete
          if (!currentChatIdRef.current || isStoppedRef.current || expectMultiLlmResponseRef.current) {
            persistActiveSession(activeRequestIdRef.current || routedSession?.requestId);
            break;
          }
          const thinkingCombined = buildCombinedContent(
            thinkingTraceRef.current,
            responseAccumulatedRef.current,
          );
          if (currentMessageRef.current) {
            // При перегенерации UI читает alternativeResponses[currentIndex], не content —
            // иначе «Думает» не появляется, пока не придёт первый chunk ответа.
            if (regenerationStateRef.current?.isRegenerating) {
              const updatedAlternatives = [...regenerationStateRef.current.alternativeResponses];
              const currentIndex = regenerationStateRef.current.currentIndex;
              if (currentIndex < updatedAlternatives.length) {
                updatedAlternatives[currentIndex] = thinkingCombined;
              } else {
                updatedAlternatives.push(thinkingCombined);
              }
              regenerationStateRef.current.alternativeResponses = updatedAlternatives;
              updateMessage(
                currentChatIdRef.current,
                currentMessageRef.current,
                thinkingCombined,
                true,
                undefined,
                updatedAlternatives,
                currentIndex,
              );
            } else {
              updateMessage(currentChatIdRef.current, currentMessageRef.current, thinkingCombined, true);
            }
          } else if (regenerationStateRef.current?.isRegenerating && currentChatIdRef.current) {
            const chat = getChatById(currentChatIdRef.current);
            const streamingAssistant = chat?.messages.find(
              (m: Message) => m.role === 'assistant' && m.isStreaming,
            );
            if (streamingAssistant) {
              currentMessageRef.current = streamingAssistant.id;
              const regen = regenerationStateRef.current;
              const updatedAlternatives = [...regen.alternativeResponses];
              const currentIndex = regen.currentIndex;
              if (currentIndex < updatedAlternatives.length) {
                updatedAlternatives[currentIndex] = thinkingCombined;
              } else {
                updatedAlternatives.push(thinkingCombined);
              }
              regenerationStateRef.current.alternativeResponses = updatedAlternatives;
              updateMessage(
                currentChatIdRef.current,
                streamingAssistant.id,
                thinkingCombined,
                true,
                undefined,
                updatedAlternatives,
                currentIndex,
              );
            }
          } else {
            const regenAssistantId = resolveRegenAssistantMessageId();
            if (regenerationStateRef.current?.isRegenerating && regenAssistantId && currentChatIdRef.current) {
              currentMessageRef.current = regenAssistantId;
              const regen = regenerationStateRef.current;
              const updatedAlternatives = [...regen.alternativeResponses];
              const currentIndex = regen.currentIndex;
              if (currentIndex < updatedAlternatives.length) {
                updatedAlternatives[currentIndex] = thinkingCombined;
              } else {
                updatedAlternatives.push(thinkingCombined);
              }
              regenerationStateRef.current.alternativeResponses = updatedAlternatives;
              updateMessage(
                currentChatIdRef.current,
                regenAssistantId,
                thinkingCombined,
                true,
                undefined,
                updatedAlternatives,
                currentIndex,
              );
            } else if (!regenerationStateRef.current?.isRegenerating) {
              // Создаём сообщение заранее, чтобы thinking был виден до первого chunk
              const messageId = addMessage(currentChatIdRef.current, {
                role: 'assistant',
                content: thinkingCombined,
                timestamp: new Date().toISOString(),
                isStreaming: true,
                generationStartedAtMs: Date.now(),
              });
              currentMessageRef.current = messageId;
            }
          }
        }
        persistActiveSession(activeRequestIdRef.current || routedSession?.requestId);
        break;

      case 'multi_llm_start':
        // Начало генерации от нескольких моделей
        if (!currentChatIdRef.current) return;

        expectMultiLlmResponseRef.current = true;

        expectedModelsCountRef.current = data.total_models || 0;
        
        // Создаем сообщение для multi-llm режима
        if (!multiLLMMessageRef.current) {
          const messageId = addMessage(currentChatIdRef.current, {
            role: 'assistant',
            content: '',
            timestamp: new Date().toISOString(),
            isStreaming: true,
            multiLLMResponses: [],
            generationStartedAtMs: Date.now(),
          });
          multiLLMMessageRef.current = messageId;
          multiLLMResponsesRef.current.clear();
        }
        persistActiveSession(activeRequestIdRef.current || routedSession?.requestId);
        break;

      case 'multi_llm_chunk':
        // Потоковая генерация от одной модели в режиме multi-llm
        touchStreamActivity(routedSession?.requestId || activeRequestIdRef.current, { streamData: true });
        if (!currentChatIdRef.current) return;
        if (isStoppedRef.current) return;

        expectMultiLlmResponseRef.current = true;

        const modelName = data.model || 'unknown';
        
        // Создаем или обновляем сообщение для multi-llm режима
        if (!multiLLMMessageRef.current) {
          const messageId = addMessage(currentChatIdRef.current, {
            role: 'assistant',
            content: '',
            timestamp: new Date().toISOString(),
            isStreaming: true,
            multiLLMResponses: [],
            generationStartedAtMs: Date.now(),
          });
          multiLLMMessageRef.current = messageId;
          multiLLMResponsesRef.current.clear();
        }
        
        // Обновляем ответ для конкретной модели
        const existingResponse = multiLLMResponsesRef.current.get(modelName);
        if (existingResponse) {
          existingResponse.content = data.accumulated || data.chunk;
          existingResponse.isStreaming = true;
        } else {
          multiLLMResponsesRef.current.set(modelName, {
            model: modelName,
            content: data.accumulated || data.chunk,
            isStreaming: true,
            generationStartedAtMs: Date.now(),
          });
        }
        
        // Обновляем сообщение с новыми данными
        if (multiLLMMessageRef.current) {
          const merged = mergeMultiLlmSocketPayload(
            currentChatIdRef.current,
            multiLLMMessageRef.current,
            Array.from(multiLLMResponsesRef.current.values()),
          );
          updateMessage(currentChatIdRef.current, multiLLMMessageRef.current, undefined, true, merged);
        }
        persistActiveSession(activeRequestIdRef.current || routedSession?.requestId);
        break;

      case 'multi_llm_complete':
        // Генерация от одной модели завершена
        if (!currentChatIdRef.current) return;
        if (isStoppedRef.current) return;
        
        const completedModel = data.model || 'unknown';
        const completedContent = data.response || '';
        const hasError = data.error || false;
        
        // Создаем сообщение для multi-llm режима, если его еще нет
        if (!multiLLMMessageRef.current) {
          const messageId = addMessage(currentChatIdRef.current, {
            role: 'assistant',
            content: '',
            timestamp: new Date().toISOString(),
            isStreaming: true,
            multiLLMResponses: [],
            generationStartedAtMs: Date.now(),
          });
          multiLLMMessageRef.current = messageId;
        }
        
        // Обновляем или добавляем ответ для завершенной модели.
        // В режиме thinking финальный data.response часто без <think> (reasoning ушёл в стрим) —
        // сохраняем блок рассуждений из последнего multi_llm_chunk.
        const prevStreamed = multiLLMResponsesRef.current.get(completedModel)?.content || '';
        let finalContent = completedContent;
        if (!hasError && prevStreamed) {
          const thinkMatch = prevStreamed.match(/<think>[\s\S]*?<\/think>/i);
          if (thinkMatch && !/<think>/i.test(completedContent)) {
            finalContent = `${thinkMatch[0]}\n\n${completedContent}`.trim();
          }
        }
        const prevSlot = multiLLMResponsesRef.current.get(completedModel);
        const slotStarted = prevSlot?.generationStartedAtMs || Date.now();
        multiLLMResponsesRef.current.set(completedModel, {
          model: completedModel,
          content: finalContent,
          isStreaming: false,
          error: hasError,
          generationStartedAtMs: slotStarted,
          generationDurationSec: Math.max(1, Math.round((Date.now() - slotStarted) / 1000)),
        });
        
        // Обновляем сообщение с актуальными данными
        const allResponses = mergeMultiLlmSocketPayload(
          currentChatIdRef.current,
          multiLLMMessageRef.current,
          Array.from(multiLLMResponsesRef.current.values()),
        );
        updateMessage(currentChatIdRef.current, multiLLMMessageRef.current, undefined, false, allResponses);
        
        // Считаем только РЕАЛЬНО завершённые модели (isStreaming === false),
        // а не .size — в Map могут быть модели, которые ещё стримят чанки.
        const completedCount = Array.from(multiLLMResponsesRef.current.values())
          .filter(r => !r.isStreaming).length;
        const expectedCount = expectedModelsCountRef.current;
        const totalFromEvent = typeof data.total === 'number' ? data.total : 0;
        const threshold = Math.max(expectedCount, totalFromEvent);

        if (threshold > 0 && completedCount >= threshold) {
          incrementTabNotification();
          if (currentChatIdRef.current) {
            setChatLoading(currentChatIdRef.current, false);
          }
          // НЕ сбрасываем expectMultiLlmResponseRef здесь — он должен оставаться true
          // до следующего sendMessage(), чтобы блокировать любой запоздалый chat_complete.
          const finalResponses = mergeMultiLlmSocketPayload(
            currentChatIdRef.current,
            multiLLMMessageRef.current,
            Array.from(multiLLMResponsesRef.current.values()),
          );
          updateMessage(
            currentChatIdRef.current,
            multiLLMMessageRef.current,
            undefined,
            false,
            finalResponses,
          );
          const toastPreview = finalResponses
            .map((r) => (typeof r.content === 'string' ? r.content : ''))
            .filter(Boolean)
            .join(' · ');
          const multiChatId = currentChatIdRef.current;
          if (multiChatId) {
            maybeNotifyGenerationComplete(multiChatId, toastPreview);
          }
          multiLLMMessageRef.current = null;
          multiLLMResponsesRef.current.clear();
          expectedModelsCountRef.current = 0;
          currentMessageRef.current = null;
          {
            const doneId = activeRequestIdRef.current || routedSession?.requestId || null;
            endStreamSession(doneId);
            activateAnotherLiveSession(doneId);
          }
          clearMcpToolActivity();
        } else {
          persistActiveSession(activeRequestIdRef.current || routedSession?.requestId);
        }
        
        break;

      case 'chunk':
        // Потоковая генерация - обновляем существующее сообщение
        touchStreamActivity(routedSession?.requestId || activeRequestIdRef.current, { streamData: true });
        if (!currentChatIdRef.current) {
          
          return;
        }

        if (expectMultiLlmResponseRef.current || multiLLMMessageRef.current) {
          return;
        }

        // Накапливаем чистый текст ответа (без thinking) отдельно.
        // Бэкенд шлёт stream_seq (монотонный). Опоздавший пакет с меньшим seq
        // отбрасываем — это и есть «гонка порядка», из‑за которой презентация
        // замирала: длинный чанк пришёл раньше короткого, а дальше все короче
        // отбрасывались по длине навсегда / надолго.
        {
          const incomingAcc =
            typeof data?.accumulated === 'string'
              ? data.accumulated
              : typeof data?.chunk === 'string'
                ? data.chunk
                : '';
          const prevAcc = responseAccumulatedRef.current;
          const candidateAcc =
            typeof data?.accumulated === 'string'
              ? incomingAcc
              : prevAcc + (typeof data?.chunk === 'string' ? data.chunk : '');

          const incomingSeq =
            typeof data?.stream_seq === 'number' && Number.isFinite(data.stream_seq)
              ? data.stream_seq
              : null;

          let keepPrev = false;
          if (incomingSeq != null) {
            if (incomingSeq <= lastStreamSeqRef.current) {
              keepPrev = true;
              try {
                if (localStorage.getItem('astra:debug:presentation') === '1') {
                  // eslint-disable-next-line no-console
                  console.warn('[presentation] устаревший чанк по stream_seq — отбрасываю', {
                    incomingSeq,
                    lastSeq: lastStreamSeqRef.current,
                    prevLen: prevAcc.length,
                    candidateLen: candidateAcc.length,
                  });
                }
              } catch {
                /* no-op */
              }
            } else {
              lastStreamSeqRef.current = incomingSeq;
            }
          } else {
            // Fallback без stream_seq (старый бэкенд): не откатываем по длине,
            // но разрешаем укорочение после вырезания reasoning.
            const prevVisibleLen = stripReasoningMarkers(prevAcc).length;
            const candVisibleLen = stripReasoningMarkers(candidateAcc).length;
            keepPrev = !(
              candidateAcc.length >= prevAcc.length || candVisibleLen >= prevVisibleLen
            );
            if (keepPrev) {
              try {
                if (localStorage.getItem('astra:debug:presentation') === '1') {
                  // eslint-disable-next-line no-console
                  console.warn('[presentation] чанк короче накопленного — отбрасываю (гонка порядка)', {
                    prevLen: prevAcc.length,
                    candidateLen: candidateAcc.length,
                    prevVisibleLen,
                    candVisibleLen,
                  });
                }
              } catch {
                /* no-op */
              }
            }
          }
          responseAccumulatedRef.current = keepPrev ? prevAcc : candidateAcc;
        }
        // Итоговый контент = thinking (если есть) + ответ
        const chunkCombined = buildCombinedContent(
          thinkingTraceRef.current,
          responseAccumulatedRef.current,
        );

        if (currentMessageRef.current) {
          // Проверяем, находимся ли мы в режиме перегенерации (используем ref вместо getCurrentChat)
          if (regenerationStateRef.current && regenerationStateRef.current.isRegenerating) {
            // Это перегенерация - используем данные из ref
            const updatedAlternatives = [...regenerationStateRef.current.alternativeResponses];
            const currentIndex = regenerationStateRef.current.currentIndex;
            
            // Обновляем ответ по текущему индексу
            if (currentIndex < updatedAlternatives.length) {
              updatedAlternatives[currentIndex] = chunkCombined;
            } else {
              updatedAlternatives.push(chunkCombined);
            }
            
            // Обновляем ref с новым содержимым
            regenerationStateRef.current.alternativeResponses = updatedAlternatives;
            
            updateMessage(
              currentChatIdRef.current,
              currentMessageRef.current,
              chunkCombined,
              true,
              undefined,
              updatedAlternatives,
              currentIndex
            );
          } else {
            // Обычное обновление
            updateMessage(currentChatIdRef.current, currentMessageRef.current, chunkCombined, true);
          }
        } else if (!isStoppedRef.current) {
          if (regenerationStateRef.current?.isRegenerating && currentChatIdRef.current) {
            const chat = getChatById(currentChatIdRef.current);
            const streamingAssistant = chat?.messages.find(
              (m: Message) => m.role === 'assistant' && m.isStreaming,
            );
            if (streamingAssistant) {
              currentMessageRef.current = streamingAssistant.id;
              const regen = regenerationStateRef.current;
              const updatedAlternatives = [...regen.alternativeResponses];
              const currentIndex = regen.currentIndex;
              if (currentIndex < updatedAlternatives.length) {
                updatedAlternatives[currentIndex] = chunkCombined;
              } else {
                updatedAlternatives.push(chunkCombined);
              }
              regenerationStateRef.current.alternativeResponses = updatedAlternatives;
              updateMessage(
                currentChatIdRef.current,
                streamingAssistant.id,
                chunkCombined,
                true,
                undefined,
                updatedAlternatives,
                currentIndex,
              );
              break;
            }
          }
          // Создаем новое сообщение для стриминга (только если генерация не была остановлена)
          if (regenerationStateRef.current?.isRegenerating) {
            break;
          }
          const messageId = addMessage(currentChatIdRef.current, {
            role: 'assistant',
            content: chunkCombined,
            timestamp: new Date().toISOString(),
            isStreaming: true,
            generationStartedAtMs: Date.now(),
          });
          currentMessageRef.current = messageId;
        }
        persistActiveSession(activeRequestIdRef.current || routedSession?.requestId);
        break;

      case 'complete': {
        window.dispatchEvent(
          new CustomEvent('astrachatCodingProgress', { detail: { active: false } }),
        );
        // Если текущий запрос является multi-LLM (флаг остаётся true весь жизненный
        // цикл запроса, до следующего sendMessage), полностью игнорируем chat_complete:
        // финализация уже выполнена в multi_llm_complete, создавать обычное сообщение
        // или вызывать setLoading нельзя — это приведёт к дублю и зависанию кнопки стоп.
        if (expectMultiLlmResponseRef.current || multiLLMMessageRef.current) {
          break;
        }

        const rawDs = data.document_search;
        let docSearch: Message['documentSearch'] | undefined;
        if (rawDs && typeof rawDs === 'object') {
          const ds = rawDs as Record<string, unknown>;
          const hitsRaw = Array.isArray(ds.hits) ? ds.hits : [];
          const hits = hitsRaw
            .filter((h): h is Record<string, unknown> => Boolean(h) && typeof h === 'object')
            .map((h) => ({
              file: String(h.file ?? ''),
              anchor: String(h.anchor ?? ''),
              relevance: Number(h.relevance ?? 0),
              content: String(h.content ?? ''),
              chunkIndex: Number(h.chunkIndex ?? h.chunk_index ?? 0),
              documentId: Number(h.documentId ?? h.document_id ?? 0),
              store: String(h.store ?? ''),
            }));
          const sourceFiles = Array.isArray(ds.sourceFiles)
            ? ds.sourceFiles.map(String)
            : Array.isArray(ds.source_files)
              ? ds.source_files.map(String)
              : Array.from(new Set(hits.map((h) => h.file).filter(Boolean)));
          if (!hits.length && !sourceFiles.length) {
            docSearch = { query: String(ds.query ?? '') };
          } else {
            docSearch = {
              query: String(ds.query ?? ''),
              sourceFiles,
              hits,
            };
          }
        }

        // Показываем браузерное уведомление, если уведомления включены
        if (areNotificationsEnabled() && isNotificationSupported()) {
          try {
            showBrowserNotification('Сообщение готово', {
              body: 'Ассистент завершил генерацию ответа',
              icon: '/astra.ico',
            });
          } catch (error) {
            console.error('Ошибка при показе уведомления:', error);
          }
        }
        incrementTabNotification();

        // КРИТИЧЕСКИ ВАЖНО: ВСЕГДА сбрасываем состояние загрузки В ПЕРВУЮ ОЧЕРЕДЬ
        // Только для чата этой сессии — не трогаем другие параллельные генерации.
        const chatId = currentChatIdRef.current || routedSession?.chatId || '';
        if (chatId) {
          setChatLoading(chatId, false);
        }

        if (!chatId) {
          if (currentMessageRef.current) {
            currentMessageRef.current = null;
          }
          endStreamSession(activeRequestIdRef.current || routedSession?.requestId);
          return;
        }
        
        const response = data.response || '';
        if (data.active_plan && typeof data.active_plan === 'string') {
          setApprovedPlan(chatId, data.active_plan);
          setDraftPlan(chatId, data.active_plan);
        }
        const responseWithReasoning =
          thinkingTraceRef.current.trim() && !response.includes('<think>')
            ? `<think>${thinkingTraceRef.current.trim()}</think>\n\n${response}`
            : response;
        const wasStreaming = Boolean(data.was_streaming);
        const serverDurationSec =
          typeof data.generation_duration_sec === 'number' && data.generation_duration_sec > 0
            ? Math.round(data.generation_duration_sec)
            : undefined;
        const genInlineAttachments = mapServerInlineAttachments(data.inline_attachments);
        // Живые mcp_event имеют приоритет; иначе берём итоговый список из chat_complete.
        const mcpCallsForMessage =
          mcpToolCallsRef.current.length > 0
            ? [...mcpToolCallsRef.current]
            : normalizeMcpToolCallList(data.mcp_tool_calls);
        const mcpCallsPayload = mcpCallsForMessage.length ? mcpCallsForMessage : undefined;

        let completedMessageId: string | null = null;
        if (currentMessageRef.current) {
          // Путь 1: сообщение отслеживалось через ref (потоковый режим)
          const trackedId = currentMessageRef.current;
          currentMessageRef.current = null;
          completedMessageId = trackedId;

          if (regenerationStateRef.current?.isRegenerating) {
            const regen = regenerationStateRef.current;
            const updatedAlts = [...regen.alternativeResponses];
            if (regen.currentIndex < updatedAlts.length) {
              updatedAlts[regen.currentIndex] = responseWithReasoning;
            } else {
              updatedAlts.push(responseWithReasoning);
            }
            const existingMsg = getChatById(chatId)?.messages.find((m) => m.id === trackedId);
            let variants = existingMsg?.inlineAttachmentVariants
              ? [...existingMsg.inlineAttachmentVariants]
              : [];
            if (!variants.length && existingMsg?.inlineAttachments?.length) {
              variants = [existingMsg.inlineAttachments];
            }
            if (genInlineAttachments?.length) {
              while (variants.length <= regen.currentIndex) {
                variants.push([]);
              }
              variants[regen.currentIndex] = genInlineAttachments;
            }
            const altResponses =
              variants.length > 1
                ? Array.from({ length: variants.length }, (_, i) => updatedAlts[i] ?? responseWithReasoning)
                : updatedAlts;
            updateMessage(
              chatId,
              trackedId,
              responseWithReasoning,
              false,
              undefined,
              altResponses,
              regen.currentIndex,
              docSearch,
              undefined,
              mcpCallsPayload,
              genInlineAttachments ?? variants[regen.currentIndex] ?? existingMsg?.inlineAttachments,
              false,
              variants.length ? variants : undefined,
              undefined,
              false,
            );
            clearRegenerationUi();
          } else {
            const attachmentVariants = genInlineAttachments?.length ? [genInlineAttachments] : undefined;
            updateMessage(
              chatId,
              trackedId,
              responseWithReasoning,
              false,
              undefined,
              undefined,
              undefined,
              docSearch,
              undefined,
              mcpCallsPayload,
              genInlineAttachments,
              false,
              attachmentVariants,
              undefined,
              false,
            );
          }
        } else {
          // Путь 2: ref не установлен — ищем незавершённое / media-placeholder сообщение
          const currentChat = getChatById(chatId) || getCurrentChat();
          const streamingMsgs = currentChat?.messages.filter(
            (m: Message) => m.isStreaming && m.role === 'assistant'
          ) ?? [];
          const mediaPlaceholders =
            streamingMsgs.length === 0
              ? (currentChat?.messages.filter(
                  (m: Message) =>
                    m.role === 'assistant'
                    && (m.isImageGenerating || m.isVideoGenerating)
                    && !m.inlineAttachments?.length,
                ) ?? [])
              : [];

          if (streamingMsgs.length > 0 || mediaPlaceholders.length > 0) {
            const last =
              streamingMsgs.length > 0
                ? streamingMsgs[streamingMsgs.length - 1]
                : mediaPlaceholders[mediaPlaceholders.length - 1];
            completedMessageId = last.id;
            updateMessage(
              chatId,
              last.id,
              responseWithReasoning,
              false,
              undefined,
              undefined,
              undefined,
              docSearch,
              undefined,
              mcpCallsPayload,
              genInlineAttachments,
              false,
              undefined,
              undefined,
              false,
            );
          } else if (!isStoppedRef.current && response) {
            // Непотоковый режим: создаём сообщение только если его ещё нет
            const alreadyExists = currentChat?.messages.some(
              (m: Message) => m.role === 'assistant' && m.content === response && !m.isStreaming
            );
            if (!alreadyExists) {
              addMessage(chatId, {
                role: 'assistant',
                content: responseWithReasoning,
                timestamp: data.timestamp || new Date().toISOString(),
                isStreaming: false,
                isImageGenerating: false,
                isVideoGenerating: false,
                generationStartedAtMs: Date.now(),
                generationDurationSec: serverDurationSec ?? 1,
                ...(docSearch ? { documentSearch: docSearch } : {}),
                ...(mcpCallsPayload ? { mcpToolCalls: mcpCallsPayload } : {}),
                ...(genInlineAttachments ? { inlineAttachments: genInlineAttachments } : {}),
              });
            }
          }
        }

        // Серверная длительность — источник правды после F5 (пишется в metadata).
        if (completedMessageId && serverDurationSec) {
          patchMessageFields(chatId, completedMessageId, {
            generationDurationSec: serverDurationSec,
          });
        }
        if (completedMessageId && Array.isArray(data.chain_steps) && data.chain_steps.length) {
          // document_search шага оставляем как пришло с сервера (без пустых hits/sourceFiles).
          patchMessageFields(chatId, completedMessageId, {
            chainSteps: data.chain_steps.map((s: any) => {
              const mcpRaw = s?.mcp_tool_calls ?? s?.mcpToolCalls;
              return {
                agentId: Number(s?.agent_id ?? s?.agentId ?? 0),
                agentName: String(s?.agent_name ?? s?.agentName ?? 'Агент'),
                content: String(s?.content ?? ''),
                reasoning: String(s?.reasoning ?? s?.reasoning_content ?? '').trim() || undefined,
                documentSearch: s?.document_search ?? s?.documentSearch ?? undefined,
                mcpToolCalls: Array.isArray(mcpRaw) && mcpRaw.length
                  ? normalizeMcpToolCallList(mcpRaw)
                  : undefined,
              };
            }),
            chainCurrentAgent: undefined,
            hideSequentialOutputs: Boolean(data.hide_sequential_outputs),
          });
        }

        if (data.image_generation === true || data.video_generation === true || genInlineAttachments?.length) {
          window.dispatchEvent(new CustomEvent('astrachatCreationsUpdated'));
        }

        const serverTitle =
          typeof data.conversation_title === 'string' ? data.conversation_title.trim() : '';
        if (serverTitle) {
          const localTitle = getChatById(chatId)?.title;
          if (!localTitle || localTitle === 'Новый чат' || localTitle !== serverTitle) {
            updateChatTitle(chatId, serverTitle);
          }
        }
        maybeNotifyGenerationComplete(
          chatId,
          responseWithReasoning || response,
          serverTitle || undefined,
        );

        mcpToolCallsRef.current = [];
        thinkingTraceRef.current = '';
        responseAccumulatedRef.current = '';
        lastStreamSeqRef.current = 0;
        {
          const doneId = activeRequestIdRef.current || routedSession?.requestId || null;
          endStreamSession(doneId);
          activateAnotherLiveSession(doneId);
        }
        clearMcpToolActivity();
        break;
      }

      case 'error':
        if (typeof data.error === 'string') {
          const normalizedError = data.error.toLowerCase();
          if (normalizedError.includes('сессия завершена') || normalizedError.includes('не авторизован')) {
            resetStreamingRefs();
            {
              const activeSocket = socketRef.current ?? socket;
              if (activeSocket) activeSocket.disconnect();
              socketRef.current = null;
              setSocket(null);
            }
            localStorage.removeItem('auth_token');
            localStorage.removeItem('auth_user');
            showNotification('error', 'Сессия завершена. Выполнен вход в другом окне.');
            window.location.href = '/login';
            return;
          }
        }

        showNotification('error', `Ошибка сервера: ${data.error}`);
        if (currentChatIdRef.current) {
          setChatLoading(currentChatIdRef.current, false);
        }
        expectMultiLlmResponseRef.current = false;
        clearRegenerationUi();
        
        // Убираем флаг стриминга у текущего сообщения при ошибке
        if (currentChatIdRef.current && currentMessageRef.current) {
          updateMessage(currentChatIdRef.current, currentMessageRef.current, undefined, false);
        }
        
        currentMessageRef.current = null;
        // НЕ очищаем currentChatIdRef при ошибке - он нужен для следующих запросов
        // currentChatIdRef.current = null; // УДАЛЕНО
        multiLLMMessageRef.current = null;
        multiLLMResponsesRef.current.clear();
        thinkingTraceRef.current = '';
        responseAccumulatedRef.current = '';
        lastStreamSeqRef.current = 0;
        {
          const doneId = activeRequestIdRef.current || routedSession?.requestId || null;
          endStreamSession(doneId);
          activeRequestIdRef.current = null;
        }
        break;
        
      case 'stopped':
        window.dispatchEvent(
          new CustomEvent('astrachatCodingProgress', { detail: { active: false } }),
        );
        if (currentChatIdRef.current) {
          setChatLoading(currentChatIdRef.current, false);
        }
        isStoppedRef.current = true;
        expectMultiLlmResponseRef.current = false;
        clearRegenerationUi();
        
        // Убираем флаг стриминга и оставляем уже вызванные инструменты / staged-правки.
        if (currentChatIdRef.current && currentMessageRef.current) {
          const stoppedCalls = normalizeMcpToolCallList(data?.mcp_tool_calls);
          updateMessage(
            currentChatIdRef.current,
            currentMessageRef.current,
            undefined,
            false,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            stoppedCalls.length ? stoppedCalls : undefined,
          );
          currentMessageRef.current = null;
        }
        const stoppedPending = Array.isArray(data?.coding_pending_changes)
          ? data.coding_pending_changes
          : [];
        for (const item of stoppedPending) {
          if (!item || typeof item !== 'object' || !item.path) continue;
          window.dispatchEvent(
            new CustomEvent('astrachatCodingPendingChange', {
              detail: {
                workspace: String(item.workspace || ''),
                path: String(item.path),
                action: String(item.action || 'write'),
                content: item.content == null ? null : String(item.content),
                oldContent: item.old_content == null ? null : String(item.old_content),
                diff: item.diff == null ? null : String(item.diff),
                timestamp: typeof item.timestamp === 'number' ? item.timestamp * 1000 : Date.now(),
              },
            }),
          );
        }
        // Multi-LLM: снять стриминг у сообщения, затем полностью очистить refs,
        // чтобы запоздалые multi_llm_chunk/complete (уже в полёте) не создали новых сообщений.
        if (multiLLMMessageRef.current && currentChatIdRef.current) {
          const snap = Array.from(multiLLMResponsesRef.current.values()).map((r) => ({
            ...r,
            isStreaming: false,
          }));
          if (snap.length > 0) {
            const merged = mergeMultiLlmSocketPayload(
              currentChatIdRef.current,
              multiLLMMessageRef.current,
              snap,
            );
            updateMessage(
              currentChatIdRef.current,
              multiLLMMessageRef.current,
              undefined,
              false,
              merged,
            );
          } else {
            updateMessage(
              currentChatIdRef.current,
              multiLLMMessageRef.current,
              undefined,
              false,
            );
          }
        }
        multiLLMMessageRef.current = null;
        multiLLMResponsesRef.current.clear();
        expectedModelsCountRef.current = 0;
        thinkingTraceRef.current = '';
        responseAccumulatedRef.current = '';
        lastStreamSeqRef.current = 0;
        {
          const doneId = activeRequestIdRef.current || routedSession?.requestId || null;
          endStreamSession(doneId);
          activeRequestIdRef.current = null;
        }
        clearMcpToolActivity();
        break;

      case 'mcp_event': {
        if (isStoppedRef.current) break;
        touchStreamActivity(routedSession?.requestId || activeRequestIdRef.current);
        // Превью-план не рисуем — только фактические start/end.
        if (data.mcp_event_type === 'mcp_tool_plan') break;
        if (
          data.mcp_event_type &&
          data.mcp_event_type !== 'mcp_tool_start' &&
          data.mcp_event_type !== 'mcp_tool_end'
        ) {
          break;
        }
        const eventType = data.mcp_event_type === 'mcp_tool_end' ? 'mcp_tool_end' : 'mcp_tool_start';
        const record = mcpRecordFromEvent(data, eventType);
        // Дубли (повторная доставка / уже в снимке resume) по call_id+type игнорируем.
        if (mcpToolCallsRef.current.some((r) => sameMcpRecord(r, record))) break;
        const chatId =
          currentChatIdRef.current
          || routedSession?.chatId
          || (typeof data?.conversation_id === 'string' ? data.conversation_id.trim() : '')
          || null;
        dispatchMcpToolActivity(
          record,
          eventType === 'mcp_tool_start' ? 'start' : 'end',
          chatId,
        );
        mcpToolCallsRef.current = [...mcpToolCallsRef.current, record];
        // Если session.messageId ещё не проставлен — берём последний assistant в чате.
        let msgId = currentMessageRef.current || multiLLMMessageRef.current || routedSession?.messageId || null;
        if (!msgId && chatId) {
          const fallbackId = getFreshChatById(chatId)?.messages.slice().reverse().find(
            (m: Message) => m.role === 'assistant',
          )?.id;
          if (fallbackId) {
            msgId = fallbackId;
            currentMessageRef.current = fallbackId;
          }
        }
        if (chatId && msgId) {
          // Start tool → держим пузырь в live-режиме (шиммер «выполняется…»).
          const markStreaming = eventType === 'mcp_tool_start' ? true : undefined;
          const calls = [...mcpToolCallsRef.current];
          const targetChatId = chatId;
          const targetMessageId = msgId;
          const apply = () =>
            updateMessage(
              targetChatId,
              targetMessageId,
              undefined,
              markStreaming,
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              calls,
            );
          // Start коммитим сразу: end в том же тике не должен затереть «выполняется» до кадра.
          if (eventType === 'mcp_tool_start') flushSync(apply);
          else apply();
        }
        persistActiveSession(activeRequestIdRef.current || routedSession?.requestId);
        break;
      }

      default:
        console.warn('Неизвестный тип сообщения:', data.type);
    }
  };

  const sendMessage = (
    message: string,
    chatId: string,
    streaming?: boolean,
    overrideProjectId?: string | null,
    expectMultiLlm?: boolean,
    inlineData?: {
      inline_context?: string;
      inline_images?: string[];
      attachments_meta?: Array<{
        name: string;
        contentType: 'text' | 'image';
        preview?: string;
        minio_object?: string;
        minio_bucket?: string;
        size?: number;
        tokenEstimate?: number;
      }>;
      inline_attachments?: Array<{
        name: string;
        contentType: 'text' | 'image';
        minio_object?: string;
        minio_bucket?: string;
        size?: number;
      }>;
    },
  ) => {
    const useStreaming = resolveStreaming(streaming);

    if (regenerationStateRef.current?.isRegenerating) {
      return;
    }

    if (isRagSendBlocked(chatId, overrideProjectId)) {
      return;
    }

    if (!socket || !isConnected) {
      // При первом входе сокет может быть в фазе коннекта.
      // Сохраняем одно ожидающее сообщение и отправляем его после connect.
      pendingSendRef.current = { message, chatId, streaming: useStreaming, overrideProjectId, expectMultiLlm, inlineData };
      // Не прерываем активную попытку подключения — connect-обработчик сам отправит
      // отложенное сообщение. Reconnect нужен только если сокет не подключается прямо сейчас.
      if (!connectingRef.current) {
        reconnect();
      }
      showNotification('info', 'Подключаемся к серверу, сообщение будет отправлено автоматически');
      return;
    }

    // Сбрасываем отложенную отправку — иначе после reconnect возможен дубль user-сообщения.
    pendingSendRef.current = null;
    // Сохраняем chatId для обработки ответов
    currentChatIdRef.current = chatId;
    
    // Новый запрос — снимаем флаг остановки
    isStoppedRef.current = false;
    touchStreamActivity();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('astrachat-abort-follow-ups'));
      // Сброс coding-heartbeat, чтобы статус прошлого run не висел на новых пузырях.
      window.dispatchEvent(
        new CustomEvent('astrachatCodingProgress', { detail: { active: false } }),
      );
    }

    expectMultiLlmResponseRef.current = Boolean(expectMultiLlm);
    const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    activeRequestIdRef.current = requestId;

    // Новая сессия стрима: не затираем другие чаты — у каждого request_id свой state.
    multiLLMMessageRef.current = null;
    multiLLMResponsesRef.current = new Map();
    expectedModelsCountRef.current = 0;
    thinkingTraceRef.current = '';
    responseAccumulatedRef.current = '';
    lastStreamSeqRef.current = 0;
    mcpToolCallsRef.current = [];
    clearMcpToolActivity();
    beginNewStreamSession(requestId, chatId, {
      expectMultiLlm: Boolean(expectMultiLlm),
      multiLLMResponses: multiLLMResponsesRef.current,
      mediaGeneration:
        !expectMultiLlm
        && !isCodingModeEnabled(chatId)
        && (isImageGenerationModeEnabled(chatId) || isVideoGenerationModeEnabled(chatId)),
    });
    
    // Добавляем сообщение пользователя (с inline-вложениями для отображения в пузыре)
    const userMessageId = addMessage(chatId, {
      role: 'user',
      content: message,
      timestamp: new Date().toISOString(),
      ...(inlineData?.attachments_meta?.length
        ? { inlineAttachments: inlineData.attachments_meta }
        : {}),
    });

    // Сразу обновляем «Новый чат» в сайдбаре (не ждём useEffect — там уже placeholder ассистента).
    {
      const existingChat = getChatById(chatId);
      const trimmed = String(message || '').trim();
      if (existingChat?.title === 'Новый чат' && trimmed) {
        updateChatTitle(chatId, trimmed.length > 50 ? `${trimmed.substring(0, 50)}...` : trimmed);
      }
    }

    // Устанавливаем состояние загрузки
    setChatLoading(chatId, true);
    currentMessageRef.current = null;

    if (useStreaming) {
      if (expectMultiLlm) {
        const assistantMessageId = addMessage(chatId, {
          role: 'assistant',
          content: '',
          timestamp: new Date().toISOString(),
          isStreaming: true,
          multiLLMResponses: [],
          generationStartedAtMs: Date.now(),
        });
        multiLLMMessageRef.current = assistantMessageId;
        currentMessageRef.current = null;
      } else if (
        !isCodingModeEnabled(chatId)
        && isVideoGenerationModeEnabled(chatId)
        && message.trim()
      ) {
        const placeholderId = addMessage(chatId, {
          role: 'assistant',
          content: '',
          timestamp: new Date().toISOString(),
          isStreaming: true,
          isVideoGenerating: true,
          generationStartedAtMs: Date.now(),
        });
        currentMessageRef.current = placeholderId;
      } else if (
        !isCodingModeEnabled(chatId)
        && isImageGenerationModeEnabled(chatId)
        && message.trim()
      ) {
        const placeholderId = addMessage(chatId, {
          role: 'assistant',
          content: '',
          timestamp: new Date().toISOString(),
          isStreaming: true,
          isImageGenerating: true,
          generationStartedAtMs: Date.now(),
        });
        currentMessageRef.current = placeholderId;
      } else {
        // isStreaming: false — иначе скрывается «AstraChat думает...» (chatAwaitingTokens).
        const assistantMessageId = addMessage(chatId, {
          role: 'assistant',
          content: '',
          timestamp: new Date().toISOString(),
          isStreaming: false,
          generationStartedAtMs: Date.now(),
        });
        currentMessageRef.current = assistantMessageId;
      }
    }

    persistActiveSession(requestId);

    // Читаем флаги RAG из localStorage (устанавливаются в UnifiedChatPage / настройки).
    // knowledge_base_ids — отдельный scoped-канал; эти тумблеры остаются совместимы с GPB.
    const useKbRag = localStorage.getItem('use_kb_rag') === 'true';
    const useMemoryLibraryRag = localStorage.getItem('use_memory_library_rag') === 'true';

    const ragStrategy = readUserRagStrategy();
    const rawAgentId = typeof localStorage !== 'undefined' ? localStorage.getItem('active_agent_id') : null;
    const parsedAgentId = rawAgentId ? parseInt(rawAgentId, 10) : NaN;
    const agentIdForChat = Number.isFinite(parsedAgentId) ? parsedAgentId : null;
    const agentNameForChat =
      typeof localStorage !== 'undefined'
        ? (localStorage.getItem('active_agent_name') || '').trim() || null
        : null;

    // Получаем данные проекта, к которому привязан чат.
    // overrideProjectId используется когда чат только что создан и state ещё не обновился.
    const chatForProject = getChatById(chatId);
    const projectId = overrideProjectId !== undefined ? overrideProjectId : (chatForProject?.projectId || null);
    const project = projectId ? getProjectById(projectId) : null;

    // Отправляем сообщение через Socket.IO
    const skillIds = resolveSkillIds(chatId, message);
    const tagIds = resolveTagIds(message);
    const knowledgeBaseIds = getActiveKnowledgeBaseIds(chatId);
    const messageData = {
      message,
      streaming: useStreaming,
      timestamp: new Date().toISOString(),
      message_id: userMessageId,  // Передаем ID сообщения с фронтенда
      conversation_id: chatId,     // Передаем ID диалога
      use_kb_rag: useKbRag,
      use_memory_library_rag: useMemoryLibraryRag,
      rag_strategy: ragStrategy,
      /** Бэкенд подставит модель и model_settings из карточки агента (конструктор) */
      agent_id: agentIdForChat,
      agent_name: agentNameForChat,
      project_id: projectId,
      project_name: project?.name || null,
      project_memory: project?.memory || null,
      project_instructions: project?.instructions || null,
      model_comparison_enabled: Boolean(expectMultiLlm),
      model_path: resolveChatModelPath(),
      enable_thinking: resolveEnableThinking(),
      skill_ids: skillIds.length ? skillIds : undefined,
      /** БЗ из «Инструменты → Базы знаний» (scoped KB RAG на бэкенде). */
      knowledge_base_ids: knowledgeBaseIds.length ? knowledgeBaseIds : undefined,
      tag_ids: tagIds.length ? tagIds : undefined,
      // Inline-вложения (без RAG/эмбединга)
      inline_context: inlineData?.inline_context || undefined,
      inline_images: inlineData?.inline_images?.length ? inlineData.inline_images : undefined,
      inline_attachments: inlineData?.attachments_meta?.length
        ? inlineData.attachments_meta.map((a) => ({
            name: a.name,
            contentType: a.contentType,
            ...(a.minio_object ? { minio_object: a.minio_object } : {}),
            ...(a.minio_bucket ? { minio_bucket: a.minio_bucket } : {}),
            ...(typeof a.size === 'number' && a.size > 0 ? { size: a.size } : {}),
            ...(typeof a.tokenEstimate === 'number' && a.tokenEstimate > 0
              ? { tokenEstimate: a.tokenEstimate }
              : {}),
          }))
        : undefined,
      request_id: requestId,
      tool_ids: (() => {
        if (isCodingModeEnabled(chatId) && !isCodingAllowMcpEnabled(chatId)) return [];
        const ids = resolveMcpToolIds(chatId);
        return ids.length ? ids : undefined;
      })(),
      artifacts_settings: resolveArtifactsSettings(chatId),
      coding_mode: isCodingModeEnabled(chatId),
      plan_mode: isCodingPlanModeEnabled(chatId),
      review_mode: isCodingReviewModeEnabled(chatId),
      bash_approval: isCodingBashApprovalEnabled(chatId),
      allow_mcp_with_coding: isCodingAllowMcpEnabled(chatId),
      workspace_path: resolveWorkspaceForChat(project?.workspacePath),
      approved_plan: getApprovedPlan(chatId) || undefined,
      image_generation_mode: isImageGenerationModeEnabled(chatId),
      video_generation_mode: isVideoGenerationModeEnabled(chatId),
      image_gen_preset_id: readSelectedImageGenPresetId() || undefined,
    };

    socket!.emit('chat_message', messageData);
  };

  const regenerateMultiLlmSlot = (
    userMessage: string,
    assistantMessageId: string,
    chatId: string,
    slotModel: string,
    streaming?: boolean,
    overrideProjectId?: string | null,
  ) => {
    const useStreaming = resolveStreaming(streaming);

    if (!socket || !isConnected) {
      showNotification('error', 'Нет соединения с сервером');
      return;
    }

    if (isRagSendBlocked(chatId, overrideProjectId)) {
      return;
    }

    currentChatIdRef.current = chatId;
    currentMessageRef.current = null;
    clearRegenerationUi();

    isStoppedRef.current = false;
    pendingSendRef.current = null;
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('astrachat-abort-follow-ups'));
    }
    expectMultiLlmResponseRef.current = true;
    multiLLMMessageRef.current = assistantMessageId;
    multiLLMResponsesRef.current = new Map();
    expectedModelsCountRef.current = 0;
    thinkingTraceRef.current = '';
    responseAccumulatedRef.current = '';
    lastStreamSeqRef.current = 0;
    const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    activeRequestIdRef.current = requestId;
    beginNewStreamSession(requestId, chatId, {
      expectMultiLlm: true,
      multiLLMMessageId: assistantMessageId,
      multiLLMResponses: multiLLMResponsesRef.current,
    });

    const chat = getChatById(chatId);
    const msg = chat?.messages.find((m) => m.id === assistantMessageId);
    if (msg?.multiLLMResponses) {
      for (const r of msg.multiLLMResponses) {
        multiLLMResponsesRef.current.set(r.model, {
          model: r.model,
          content: multiSlotDisplayText(r),
          isStreaming: r.model === slotModel,
          error: r.error,
          generationStartedAtMs: r.model === slotModel ? Date.now() : r.generationStartedAtMs,
          generationDurationSec: r.model === slotModel ? undefined : r.generationDurationSec,
        });
      }
      const now = Date.now();
      updateMessage(
        chatId,
        assistantMessageId,
        undefined,
        true,
        msg.multiLLMResponses.map((r) =>
          r.model === slotModel
            ? {
                ...r,
                isStreaming: true,
                generationStartedAtMs: now,
                generationDurationSec: undefined,
              }
            : r,
        ),
      );
    }

    setChatLoading(chatId, true);
    persistActiveSession(requestId);

    const useKbRag = localStorage.getItem('use_kb_rag') === 'true';
    const useMemoryLibraryRag = localStorage.getItem('use_memory_library_rag') === 'true';

    const ragStrategy = readUserRagStrategy();
    const rawAgentId = typeof localStorage !== 'undefined' ? localStorage.getItem('active_agent_id') : null;
    const parsedAgentId = rawAgentId ? parseInt(rawAgentId, 10) : NaN;
    const agentIdForChat = Number.isFinite(parsedAgentId) ? parsedAgentId : null;
    const agentNameForChat =
      typeof localStorage !== 'undefined'
        ? (localStorage.getItem('active_agent_name') || '').trim() || null
        : null;

    const chatForProject = getChatById(chatId);
    const projectId = overrideProjectId !== undefined ? overrideProjectId : (chatForProject?.projectId || null);
    const project = projectId ? getProjectById(projectId) : null;

    socket.emit('chat_message', {
      message: userMessage,
      streaming: useStreaming,
      timestamp: new Date().toISOString(),
      regenerate: true,
      assistant_message_id: assistantMessageId,
      conversation_id: chatId,
      multi_llm_slot_regenerate: slotModel,
      use_kb_rag: useKbRag,
      use_memory_library_rag: useMemoryLibraryRag,
      rag_strategy: ragStrategy,
      agent_id: agentIdForChat,
      agent_name: agentNameForChat,
      project_id: projectId,
      project_name: project?.name || null,
      project_memory: project?.memory || null,
      project_instructions: project?.instructions || null,
      model_comparison_enabled: true,
      model_path: resolveChatModelPath(),
      enable_thinking: resolveEnableThinking(),
      skill_ids: (() => {
        const ids = resolveSkillIds(chatId, userMessage);
        return ids.length ? ids : undefined;
      })(),
      knowledge_base_ids: (() => {
        const ids = getActiveKnowledgeBaseIds(chatId);
        return ids.length ? ids : undefined;
      })(),
      tag_ids: (() => {
        const ids = resolveTagIds(userMessage);
        return ids.length ? ids : undefined;
      })(),
      request_id: requestId,
      tool_ids: (() => {
        if (isCodingModeEnabled(chatId) && !isCodingAllowMcpEnabled(chatId)) return [];
        const ids = resolveMcpToolIds(chatId);
        return ids.length ? ids : undefined;
      })(),
      artifacts_settings: resolveArtifactsSettings(chatId),
      coding_mode: isCodingModeEnabled(chatId),
      plan_mode: isCodingPlanModeEnabled(chatId),
      review_mode: isCodingReviewModeEnabled(chatId),
      bash_approval: isCodingBashApprovalEnabled(chatId),
      allow_mcp_with_coding: isCodingAllowMcpEnabled(chatId),
      workspace_path: resolveWorkspaceForChat(project?.workspacePath),
      approved_plan: getApprovedPlan(chatId) || undefined,
    });
  };

  const regenerateResponse = (
    userMessage: string, 
    assistantMessageId: string, 
    chatId: string, 
    alternativeResponses: string[],
    currentIndex: number,
    streaming?: boolean,
    userMessageId?: string,
  ) => {
    const useStreaming = resolveStreaming(streaming);

    if (!socket || !isConnected) {
      showNotification('error', 'Нет соединения с сервером');
      return;
    }

    if (isRagSendBlocked(chatId)) {
      return;
    }
    
    // Сохраняем chatId и ID сообщения помощника для обработки ответов
    currentChatIdRef.current = chatId;
    currentMessageRef.current = assistantMessageId;
    
    // Новый запрос — снимаем флаг остановки
    isStoppedRef.current = false;

    // Follow-up подсказки держат тот же слот LLM — сбрасываем их до regenerate,
    // иначе UI «висит» пустым, пока follow-up не освободит gen_lock.
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('astrachat-abort-follow-ups'));
    }
    
    // Сохраняем состояние перегенерации в ref
    regenerationStateRef.current = {
      isRegenerating: true,
      assistantMessageId,
      alternativeResponses: [...alternativeResponses], // Копируем массив
      currentIndex
    };
    setRegeneratingAssistantId(assistantMessageId);
    patchMessageFields(chatId, assistantMessageId, {
      generationStartedAtMs: Date.now(),
      generationDurationSec: undefined,
    });
    
    // Сбрасываем состояние для multi-llm режима
    multiLLMMessageRef.current = null;
    multiLLMResponsesRef.current = new Map();
    expectedModelsCountRef.current = 0;
    expectMultiLlmResponseRef.current = false;
    thinkingTraceRef.current = '';
    responseAccumulatedRef.current = '';
    lastStreamSeqRef.current = 0;
    mcpToolCallsRef.current = [];
    clearMcpToolActivity();
    const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    activeRequestIdRef.current = requestId;
    beginNewStreamSession(requestId, chatId, {
      messageId: assistantMessageId,
      regeneration: regenerationStateRef.current,
    });
    
    // Устанавливаем состояние загрузки
    setChatLoading(chatId, true);
    persistActiveSession(requestId);

    // Отправляем запрос на перегенерацию через Socket.IO
    // Используем тот же endpoint, но без создания нового сообщения пользователя
    const rawAgentId = typeof localStorage !== 'undefined' ? localStorage.getItem('active_agent_id') : null;
    const parsedAgentId = rawAgentId ? parseInt(rawAgentId, 10) : NaN;
    const agentIdForChat = Number.isFinite(parsedAgentId) ? parsedAgentId : null;
    const agentNameForChat =
      typeof localStorage !== 'undefined'
        ? (localStorage.getItem('active_agent_name') || '').trim() || null
        : null;
    const ragStrategy = readUserRagStrategy();
    const useKbRag = localStorage.getItem('use_kb_rag') === 'true';
    const useMemoryLibraryRag = localStorage.getItem('use_memory_library_rag') === 'true';
    const chatForProject = getChatById(chatId);
    const projectId = chatForProject?.projectId || null;
    const project = projectId ? getProjectById(projectId) : null;

    const messageData = {
      message: userMessage,
      streaming: useStreaming,
      timestamp: new Date().toISOString(),
      regenerate: true, // Флаг перегенерации
      assistant_message_id: assistantMessageId, // ID сообщения помощника для обновления
      alternative_responses: alternativeResponses,
      current_index: currentIndex,
      conversation_id: chatId,
      ...(userMessageId ? { message_id: userMessageId } : {}),
      agent_id: agentIdForChat,
      agent_name: agentNameForChat,
      project_id: projectId,
      project_name: project?.name || null,
      use_kb_rag: useKbRag,
      use_memory_library_rag: useMemoryLibraryRag,
      rag_strategy: ragStrategy,
      model_path: resolveChatModelPath(),
      enable_thinking: resolveEnableThinking(),
      skill_ids: (() => {
        const ids = resolveSkillIds(chatId, userMessage);
        return ids.length ? ids : undefined;
      })(),
      knowledge_base_ids: (() => {
        const ids = getActiveKnowledgeBaseIds(chatId);
        return ids.length ? ids : undefined;
      })(),
      tag_ids: (() => {
        const ids = resolveTagIds(userMessage);
        return ids.length ? ids : undefined;
      })(),
      request_id: requestId,
      tool_ids: (() => {
        if (isCodingModeEnabled(chatId) && !isCodingAllowMcpEnabled(chatId)) return [];
        const ids = resolveMcpToolIds(chatId);
        return ids.length ? ids : undefined;
      })(),
      artifacts_settings: resolveArtifactsSettings(chatId),
      coding_mode: isCodingModeEnabled(chatId),
      plan_mode: isCodingPlanModeEnabled(chatId),
      review_mode: isCodingReviewModeEnabled(chatId),
      bash_approval: isCodingBashApprovalEnabled(chatId),
      allow_mcp_with_coding: isCodingAllowMcpEnabled(chatId),
      workspace_path: (() => {
        const chat = getChatById(chatId);
        const pid = chat?.projectId;
        return pid ? resolveWorkspaceForChat(getProjectById(pid)?.workspacePath) : resolveWorkspaceForChat(undefined);
      })(),
      image_generation_mode: isImageGenerationModeEnabled(chatId),
      video_generation_mode: isVideoGenerationModeEnabled(chatId),
      image_gen_preset_id: readSelectedImageGenPresetId() || undefined,
    };

    socket.emit('chat_message', messageData);
  };

  const stopGeneration = () => {
    if (!socket || !isConnected) {
      showNotification('error', 'Нет соединения с сервером');
      return;
    }

    const stopChatId = currentChatIdRef.current;
    const stopRequestId = activeRequestIdRef.current;
    // Подхваченная после F5 генерация идёт с другого сокета - бэкенд найдёт её
    // только по request_id, поэтому стоп - каждой сессии этого чата. Чат - и
    // открытый на экране: у подхваченной событий могло ещё не быть (субагенты
    // молчат минутами), и активной она не становилась.
    const viewedChatId = appStateRef.current.currentChatId;
    const otherStops = Array.from(streamSessionsRef.current.values()).filter(
      (s) =>
        s.requestId !== stopRequestId && (s.chatId === stopChatId || s.chatId === viewedChatId),
    );

    // Блокируем создание новых сообщений из in-flight событий (chunk/complete)
    isStoppedRef.current = true;
    if (stopRequestId) markRequestFinished(stopRequestId);
    for (const session of Array.from(streamSessionsRef.current.values())) {
      session.isStopped = true;
      markRequestFinished(session.requestId);
      if (session.chatId) {
        setChatLoading(session.chatId, false);
        if (session.messageId) {
          updateMessage(session.chatId, session.messageId, undefined, false);
        }
        if (session.multiLLMMessageId) {
          const snap = Array.from(session.multiLLMResponses.values()).map((r) => ({
            ...r,
            isStreaming: false,
          }));
          updateMessage(
            session.chatId,
            session.multiLLMMessageId,
            undefined,
            false,
            snap.length
              ? mergeMultiLlmSocketPayload(session.chatId, session.multiLLMMessageId, snap)
              : undefined,
          );
        }
      }
    }
    streamSessionsRef.current.clear();

    socket.emit('stop_generation', {
      timestamp: new Date().toISOString(),
      ...(stopChatId ? { conversation_id: stopChatId } : {}),
      ...(stopRequestId ? { request_id: stopRequestId } : {}),
    });
    for (const s of otherStops) {
      socket.emit('stop_generation', {
        timestamp: new Date().toISOString(),
        conversation_id: s.chatId,
        request_id: s.requestId,
      });
    }

    if (stopChatId) {
      setChatLoading(stopChatId, false);
    }
    expectMultiLlmResponseRef.current = false;
    clearRegenerationUi();
    clearMcpToolActivity();

    if (stopChatId && currentMessageRef.current) {
      updateMessage(stopChatId, currentMessageRef.current, undefined, false);
      currentMessageRef.current = null;
    }

    multiLLMMessageRef.current = null;
    multiLLMResponsesRef.current.clear();
    expectedModelsCountRef.current = 0;
    thinkingTraceRef.current = '';
    responseAccumulatedRef.current = '';
    lastStreamSeqRef.current = 0;
    activeRequestIdRef.current = null;

    showNotification('info', 'Генерация остановлена');
  };

  /**
   * Чат удалён (chatId null — удалены все): останавливаем его генерацию на
   * бэкенде и молча снимаем сессии стрима и индикаторы, чтобы новый чат не
   * показывал работу агента из удалённого. Генерации других чатов не трогаем.
   */
  const abandonChatGeneration = (chatId: string | null) => {
    const matches = (id: string | null | undefined) => chatId === null || id === chatId;
    const sessions = Array.from(streamSessionsRef.current.values()).filter((s) =>
      matches(s.chatId),
    );
    const isActive = matches(currentChatIdRef.current) && Boolean(activeRequestIdRef.current);
    const requestId = sessions[0]?.requestId || (isActive ? activeRequestIdRef.current : null);
    clearMcpToolActivity(chatId);
    if (!sessions.length && !isActive) return;

    for (const s of sessions) {
      s.isStopped = true;
      streamSessionsRef.current.delete(s.requestId);
      markRequestFinished(s.requestId);
      setChatLoading(s.chatId, false);
    }
    if (isActive) {
      isStoppedRef.current = true;
      expectMultiLlmResponseRef.current = false;
      clearRegenerationUi();
      currentMessageRef.current = null;
      multiLLMMessageRef.current = null;
      multiLLMResponsesRef.current.clear();
      expectedModelsCountRef.current = 0;
      thinkingTraceRef.current = '';
      responseAccumulatedRef.current = '';
      lastStreamSeqRef.current = 0;
      activeRequestIdRef.current = null;
    }
    if (socket && isConnected) {
      socket.emit('stop_generation', {
        timestamp: new Date().toISOString(),
        ...(chatId ? { conversation_id: chatId } : {}),
        ...(requestId ? { request_id: requestId } : {}),
      });
    }
  };
  const abandonChatGenerationRef = useRef(abandonChatGeneration);
  abandonChatGenerationRef.current = abandonChatGeneration;

  useEffect(() => {
    const onChatDeleted = (e: Event) => {
      const deletedChatId = (e as CustomEvent<{ chatId?: string | null } | null>).detail?.chatId;
      abandonChatGenerationRef.current(deletedChatId || null);
    };
    window.addEventListener(CHAT_DELETED_EVENT, onChatDeleted);
    return () => window.removeEventListener(CHAT_DELETED_EVENT, onChatDeleted);
  }, []);

  // Подхваченная генерация ждёт, пока сообщения её чата загрузятся.
  useEffect(() => {
    attachPendingSessions();
  }, [appState.chats]); // eslint-disable-line react-hooks/exhaustive-deps

  const reconnect = () => {
    void forceReconnect().catch((error) => {
      console.error('Ошибка ручного переподключения WebSocket:', error);
      scheduleReconnect(2000);
    });
  };

  // До первого paint с токеном, но без сокета, isConnecting ещё false — чат показывал «нет соединения».
  useLayoutEffect(() => {
    if (!token) {
      setIsConnecting(false);
      return;
    }
    if (!isConnected) {
      setIsConnecting(true);
    }
  }, [token, isConnected]);

  useEffect(() => {
    if (!token) {
      clearReconnectSchedule();
      if (socket) {
        socketRecreateIntentRef.current = true;
        socket.removeAllListeners();
        socket.disconnect();
        setSocket(null);
      }
      setIsConnected(false);
      setIsConnecting(false);
      connectingRef.current = false;
      return;
    }

    const tokenChangedForActiveSocket =
      !!socket && !!socketAuthTokenRef.current && socketAuthTokenRef.current !== token;
    if (tokenChangedForActiveSocket) {
      void forceReconnect().catch((error) => {
        console.error('Ошибка переподключения WebSocket после смены токена:', error);
        scheduleReconnect(2000);
      });
      return;
    }

    if (!socket && !connectingRef.current) {
      void connectSocket().catch((error) => {
        console.error('Ошибка подключения WebSocket:', error);
        scheduleReconnect(2000);
      });
    }
  }, [token, socket]); // eslint-disable-line react-hooks/exhaustive-deps

  // Если сокет «завис» в disconnected-состоянии — пересоздаём соединение без F5.
  useEffect(() => {
    if (!token) return undefined;

    const watchdogId = window.setInterval(() => {
      if (!tokenRef.current || isConnected || connectingRef.current) return;
      scheduleReconnect(500);
    }, 8000);

    return () => {
      window.clearInterval(watchdogId);
    };
  }, [token, isConnected]);

  // Soft-unlock UI: бэкенд может ещё генерировать, но если чанков давно нет —
  // снимаем «Остановить», не убивая сессию. Поздние чанки снова включат стрим.
  useEffect(() => {
    const id = window.setInterval(() => {
      if (isStoppedRef.current) return;
      const last = lastStreamActivityAtRef.current;
      if (!last || Date.now() - last < STREAM_UI_STALL_MS) return;
      if (streamSoftUnlockedRef.current) return;

      const chatId = currentChatIdRef.current;
      if (!chatId) return;

      const chat = getFreshChatById(chatId);
      const hasStreaming = Boolean(
        chat?.messages.some(
          (m) => m.isStreaming || (m.multiLLMResponses?.some((r) => r.isStreaming) ?? false),
        ),
      );
      if (!hasStreaming && !currentMessageRef.current && !multiLLMMessageRef.current) {
        return;
      }

      streamSoftUnlockedRef.current = true;
      setChatLoading(chatId, false);

      if (currentMessageRef.current) {
        updateMessage(chatId, currentMessageRef.current, undefined, false);
      }
      if (multiLLMMessageRef.current) {
        const snap = Array.from(multiLLMResponsesRef.current.values()).map((r) => ({
          ...r,
          isStreaming: false,
        }));
        updateMessage(
          chatId,
          multiLLMMessageRef.current,
          undefined,
          false,
          snap.length
            ? mergeMultiLlmSocketPayload(chatId, multiLLMMessageRef.current, snap)
            : undefined,
        );
      }

      showNotification(
        'warning',
        'Давно нет новых фрагментов ответа — кнопка разблокирована. Генерация на сервере могла ещё идти; текст обновится, когда придут данные.',
      );
    }, 15000);

    return () => window.clearInterval(id);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      if (!tokenRef.current || isConnected || connectingRef.current) return;
      scheduleReconnect(300);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [isConnected]);

  useEffect(() => {
    if (!isConnected || !socket || !pendingSendRef.current) return;
    if (regenerationStateRef.current?.isRegenerating) {
      pendingSendRef.current = null;
      return;
    }
    const pending = pendingSendRef.current;
    pendingSendRef.current = null;
    sendMessage(pending.message, pending.chatId, pending.streaming, pending.overrideProjectId, pending.expectMultiLlm, pending.inlineData);
  }, [isConnected]); // eslint-disable-line react-hooks/exhaustive-deps

  const onMultiLLMEvent = (event: string, handler: (data: any) => void) => {
    if (socket) {
      socket.on(event, handler);
    }
  };

  const offMultiLLMEvent = (event: string, handler: (data: any) => void) => {
    if (socket) {
      socket.off(event, handler);
    }
  };

  const contextValue: SocketContextType = {
    socket,
    isConnected,
    isConnecting,
    sendMessage,
    regenerateResponse,
    regenerateMultiLlmSlot,
    stopGeneration,
    reconnect,
    regeneratingAssistantId,
    onMultiLLMEvent,
    offMultiLLMEvent,
  };

  return (
    <SocketContext.Provider value={contextValue}>
      {children}
    </SocketContext.Provider>
  );
}

export function useSocket() {
  const context = useContext(SocketContext);
  if (!context) {
    throw new Error('useSocket must be used within a SocketProvider');
  }
  return context;
}