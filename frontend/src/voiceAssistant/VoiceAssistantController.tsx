import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAppActions, useAppContext } from '../contexts/AppContext';
import { useAuth } from '../contexts/AuthContext';
import { useSocket } from '../contexts/SocketContext';
import { useFeatureAccess } from '../hooks/useFeatureAccess';
import { getMcpToolIdsForChat } from '../mcp/selectionStorage';
import { executeVoiceIntent } from './intentExecutor';
import { looksLikeIncompleteVoiceCommand, looksLikeVoiceCommand } from './commandShape';
import { matchLocalIntent } from './intentMatcher';
import { enableMcpServerForVoiceChat, extractMcpTask } from './mcpVoice';
import { parseIntentRemote } from './parseRemote';
import { startLiveAsk, type LiveAskHandle } from './liveAsk';
import {
  loadVoiceAssistantSettings,
  updateVoiceAssistantSettings,
} from './settings';
import { ContinuousSpeechRecognition, isWebSpeechAvailable } from './speechRecognition';
import { speakConfirmation, stopVoiceAssistantSpeech } from './ttsConfirm';
import {
  bargeInStopAll,
  isLiveTtsSpeaking,
  isMicMutedForTts,
  unlockAudioPlayback,
} from './ttsQueue';
import { appendVaHistory } from './conversationHistory';
import { fetchVaTtsStatus } from './ttsStatus';
import { detectWakeWord, normalizeSpeechText } from './wakeWord';
import { WhisperFallbackListener } from './whisperFallback';
import { looksLikeNoiseTranscript } from './noiseFilter';
import { SpeakerMicGate } from './speakerMic';
import { checkOwnerPcm, fetchVoiceIdStatus } from './voiceCheck';
import { fetchVoiceProfile } from './voiceProfile';
import VoiceAssistantStatusChip from './VoiceAssistantStatusChip';
import { vaLog, vaWarn } from './log';
import {
  ASTRA_ACTIVATE_VOICE_ASSISTANT,
  ASTRA_DEACTIVATE_VOICE_ASSISTANT,
} from '../constants/hotkeys';
import {
  VOICE_ASSISTANT_SETTINGS_CHANGED,
  VOICE_ASSISTANT_VOICE_ID_CHANGED,
  type VoiceAssistantSettings,
  type VoiceAssistantStatus,
} from './types';

/** Пауза после конца фразы перед запуском команды. Web Speech часто финализирует кусок фразы. */
const COMMAND_IDLE_MS = 1200;
const COMMAND_MAX_MS = 8000;
const COMMAND_FINAL_MS = 1100;
/** Игнор эха TTS сразу после старта озвучки */
const BARGE_IN_GRACE_MS = 900;

/**
 * Always-on VA: Web Speech STT + streaming LLM (SSE) + TTS по фразам + barge-in.
 */
export default function VoiceAssistantController() {
  const navigate = useNavigate();
  const { state } = useAppContext();
  const { createChat, setCurrentChat, deleteChat, showNotification } = useAppActions();
  const { sendMessage, stopGeneration } = useSocket();
  const { token } = useAuth();
  const { canUseMcp } = useFeatureAccess();

  const [settings, setSettings] = useState<VoiceAssistantSettings>(() =>
    loadVoiceAssistantSettings(),
  );
  const [status, setStatus] = useState<VoiceAssistantStatus>({
    phase: 'idle',
    engine: 'none',
    micMuted: false,
  });

  const settingsRef = useRef(settings);
  const statusRef = useRef(status);
  const stateRef = useRef(state);
  const depsRef = useRef({
    navigate,
    createChat,
    setCurrentChat,
    deleteChat,
    sendMessage,
    stopGeneration,
    showNotification,
    token,
    canUseMcp,
  });
  const commandBufferRef = useRef('');
  const commandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commandDeadlineRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const busyRef = useRef(false);
  const srRef = useRef<ContinuousSpeechRecognition | null>(null);
  const whisperRef = useRef<WhisperFallbackListener | null>(null);
  const runCommandRef = useRef<(raw: string) => Promise<void>>(async () => undefined);
  const beginCaptureRef = useRef<(seed?: string) => void>(() => undefined);
  const liveAskRef = useRef<LiveAskHandle | null>(null);
  const sileroOkRef = useRef<boolean | null>(null);
  const speakStartedAtRef = useRef(0);
  /** После включения VA горячей клавишей — сразу начать захват команды. */
  const pendingHotkeyActivateRef = useRef(false);
  /** Пауза микрофона без выключения ассистента. */
  const micMutedRef = useRef(false);
  const micGateRef = useRef<SpeakerMicGate | null>(null);
  const voiceEnrolledRef = useRef(false);
  const lastCommandRef = useRef('');
  const speechQueueRef = useRef(Promise.resolve());

  settingsRef.current = settings;
  statusRef.current = status;
  stateRef.current = state;
  depsRef.current = {
    navigate,
    createChat,
    setCurrentChat,
    deleteChat,
    sendMessage,
    stopGeneration,
    showNotification,
    token,
    canUseMcp,
  };

  const publishStatus = useCallback((patch: Partial<VoiceAssistantStatus>) => {
    setStatus((prev) => {
      const next = { ...prev, ...patch };
      statusRef.current = next;
      return next;
    });
  }, []);

  const clearCommandTimers = useCallback(() => {
    if (commandTimerRef.current) {
      clearTimeout(commandTimerRef.current);
      commandTimerRef.current = null;
    }
    if (commandDeadlineRef.current) {
      clearTimeout(commandDeadlineRef.current);
      commandDeadlineRef.current = null;
    }
  }, []);

  const doBargeIn = useCallback(
    (heard: string) => {
      vaLog('barge_in', { heard });
      liveAskRef.current?.abort();
      liveAskRef.current = null;
      bargeInStopAll();
      stopVoiceAssistantSpeech();
      busyRef.current = false;
      publishStatus({ phase: 'capturing_command', lastHeard: heard, lastError: undefined });
      // Остаток речи пользователя — новая команда/вопрос
      const cleaned = heard.trim();
      if (cleaned.length > 2) {
        commandBufferRef.current = cleaned;
        if (commandTimerRef.current) clearTimeout(commandTimerRef.current);
        commandTimerRef.current = setTimeout(() => {
          const buf = commandBufferRef.current.trim();
          if (!buf || looksLikeIncompleteVoiceCommand(buf)) return;
          void runCommandRef.current(buf);
        }, COMMAND_FINAL_MS);
      }
    },
    [publishStatus],
  );

  const verifyOwnerVoice = useCallback(async (): Promise<boolean> => {
    if (!voiceEnrolledRef.current) return true;
    const gate = micGateRef.current;
    if (!gate?.active) return true;
    const { pcm, rate } = gate.recentPcm16(5);
    if (pcm.length < 1600) return true;
    const verdict = await checkOwnerPcm(pcm, rate);
    if (!verdict.owner) {
      vaLog('ignored_not_owner', { short: verdict.short });
      return false;
    }
    return true;
  }, []);

  const runCommand = useCallback(
    async (raw: string) => {
      const text = String(raw || '').trim();
      if (!text || busyRef.current) return;
      busyRef.current = true;
      clearCommandTimers();
      commandBufferRef.current = '';
      lastCommandRef.current = text;
      const ownerPromise = verifyOwnerVoice();
      publishStatus({ phase: 'executing', lastCommand: text, lastError: undefined, lastAnswer: undefined });
      vaLog('command', { text });
      appendVaHistory('user', text, 'question');

      const d = depsRef.current;
      const s = settingsRef.current;
      const ignoreNotOwner = () => {
        vaLog('command_ignored_not_owner', { text });
        if (settingsRef.current.enabled) {
          publishStatus({ phase: 'listening_wake', lastHeard: undefined, lastAnswer: undefined });
        }
      };
      try {
        // Локальный match — без сети (быстрые UI-команды)
        let intent = matchLocalIntent(text);
        let source: 'local' | 'remote' | 'ask' | null = intent ? 'local' : null;
        let askText = text;
        const mcpTask = intent ? null : extractMcpTask(text);

        if (mcpTask) {
          if (!d.canUseMcp) {
            if (!(await ownerPromise)) {
              ignoreNotOwner();
              return;
            }
            const msg = 'MCP недоступен';
            appendVaHistory('assistant', msg, 'confirm');
            publishStatus({ lastAnswer: msg, lastError: 'mcp_forbidden' });
            await speakConfirmation(msg);
            return;
          }
          const chatId = stateRef.current.currentChatId;
          if (!chatId) {
            if (!(await ownerPromise)) {
              ignoreNotOwner();
              return;
            }
            const msg = 'Нет активного чата';
            appendVaHistory('assistant', msg, 'confirm');
            publishStatus({ lastAnswer: msg, lastError: 'no_chat' });
            await speakConfirmation(msg);
            return;
          }
          const enabled = await enableMcpServerForVoiceChat(chatId, mcpTask.server);
          if (!enabled.ok) {
            if (!(await ownerPromise)) {
              ignoreNotOwner();
              return;
            }
            appendVaHistory('assistant', enabled.confirmPhrase, 'confirm');
            publishStatus({ lastAnswer: enabled.confirmPhrase, lastError: 'mcp_not_found' });
            await speakConfirmation(enabled.confirmPhrase);
            return;
          }
          askText = mcpTask.task;
          intent = null;
          source = 'ask';
          vaLog('mcp_task', { text, task: askText, server: enabled.serverId });
        } else if (!intent && looksLikeVoiceCommand(text)) {
          // Remote parse только если фраза похожа на команду. Вопросы идут сразу в ask.
          const remote = await parseIntentRemote(text);
          if (remote && remote.id !== 'unknown') {
            intent = remote;
            source = 'remote';
          }
        }

        // Свободный вопрос → streaming LLM сразу, озвучка после проверки голоса
        if (!intent || intent.id === 'unknown') {
          const chatId = stateRef.current.currentChatId;
          const toolIds =
            d.canUseMcp && chatId ? getMcpToolIdsForChat(chatId) : [];
          vaLog('fallback_ask_live', { text: askText, toolIds });
          publishStatus({
            phase: toolIds.length ? 'executing' : 'speaking',
            lastHeard: text,
          });
          speakStartedAtRef.current = Date.now();

          if (sileroOkRef.current === null) {
            void fetchVaTtsStatus().then((st) => {
              sileroOkRef.current = st.available;
              publishStatus({
                sileroBlocked: st.blocked,
                ttsEngine: s.ttsEngine === 'silero' && st.available ? 'silero' : 'browser',
              });
            });
          }

          const handle = startLiveAsk(
            askText,
            {
              voice_id: s.voiceId,
              voice_speaker: s.voiceSpeaker,
              speech_rate: s.speechRate,
              // auto → browser (см. ttsQueue) — чтобы ответ было слышно
              engine: s.ttsEngine,
              sileroAvailable: sileroOkRef.current !== false,
            },
            {
              waitUntilSpeak: ownerPromise,
              toolIds,
              chatId,
              onStatus: (phase) => {
                if (phase === 'executing') publishStatus({ phase: 'executing' });
              },
              onToken: (_chunk, full) => {
                publishStatus({ lastAnswer: full, phase: 'speaking' });
                speakStartedAtRef.current = speakStartedAtRef.current || Date.now();
              },
              onDone: (full) => {
                publishStatus({ lastAnswer: full });
                if (full.trim()) appendVaHistory('assistant', full, 'answer');
              },
              onError: (err) => {
                publishStatus({ lastError: err });
                appendVaHistory('system', err, 'error');
              },
            },
          );
          liveAskRef.current = handle;
          const [isOwner, answer] = await Promise.all([ownerPromise, handle.done]);
          const wasAborted = handle.aborted();
          liveAskRef.current = null;
          if (!isOwner) {
            ignoreNotOwner();
            return;
          }
          if (answer) {
            vaLog('answer', { text, answer: answer.slice(0, 200) });
            publishStatus({ lastCommand: text, lastAnswer: answer });
          } else if (!wasAborted) {
            vaWarn('intent_unknown_or_empty', { text });
            if (!isLiveTtsSpeaking()) {
              const msg = 'Не удалось получить ответ. Повторите вопрос.';
              appendVaHistory('assistant', msg, 'confirm');
              await speakConfirmation(msg);
            }
          }
          return;
        }

        if (!(await ownerPromise)) {
          ignoreNotOwner();
          return;
        }

        vaLog('intent', {
          text,
          source,
          id: intent.id,
          params: intent.params || {},
          confidence: intent.confidence,
        });

        publishStatus({ phase: 'speaking' });
        speakStartedAtRef.current = Date.now();
        const result = await executeVoiceIntent(intent, {
          navigate: d.navigate,
          state: stateRef.current,
          createChat: d.createChat,
          setCurrentChat: d.setCurrentChat,
          deleteChat: d.deleteChat,
          sendMessage: d.sendMessage,
          stopGeneration: d.stopGeneration,
          showNotification: d.showNotification,
          token: d.token,
          confirmTts: s.confirmTts,
          canUseMcp: d.canUseMcp,
        });

        if (result.ok) {
          vaLog('action_ok', {
            text,
            intent: intent.id,
            confirm: result.confirmPhrase || null,
          });
          if (result.confirmPhrase) {
            appendVaHistory('assistant', result.confirmPhrase, 'confirm');
            publishStatus({ lastAnswer: result.confirmPhrase });
          }
        } else {
          vaWarn('action_fail', {
            text,
            intent: intent.id,
            error: result.error || null,
          });
          if (result.confirmPhrase && s.confirmTts) {
            appendVaHistory('assistant', result.confirmPhrase, 'confirm');
            await speakConfirmation(result.confirmPhrase);
          }
          if (result.error) {
            publishStatus({ lastError: result.error });
            appendVaHistory('system', result.error, 'error');
          }
        }
      } finally {
        busyRef.current = false;
        liveAskRef.current = null;
        if (settingsRef.current.enabled) {
          publishStatus({ phase: 'listening_wake' });
        } else {
          publishStatus({ phase: 'idle' });
        }
      }
    },
    [clearCommandTimers, publishStatus, verifyOwnerVoice],
  );

  const beginCapture = useCallback(
    (seed = '') => {
      if (busyRef.current && !isLiveTtsSpeaking()) return;
      commandBufferRef.current = seed;
      vaLog('wake', { remainder: seed || null });
      publishStatus({ phase: 'capturing_command', lastHeard: seed || '…' });
      clearCommandTimers();
      commandDeadlineRef.current = setTimeout(() => {
        const buf = commandBufferRef.current.trim();
        if (buf) void runCommandRef.current(buf);
        else {
          vaLog('capture_timeout_empty');
          publishStatus({ phase: 'listening_wake' });
        }
      }, COMMAND_MAX_MS);
      if (seed.trim()) {
        commandTimerRef.current = setTimeout(() => {
          const buf = commandBufferRef.current.trim();
          if (!buf || looksLikeIncompleteVoiceCommand(buf)) return;
          void runCommandRef.current(buf);
        }, COMMAND_IDLE_MS);
      }
    },
    [clearCommandTimers, publishStatus],
  );

  runCommandRef.current = runCommand;
  beginCaptureRef.current = beginCapture;

  const pauseMicListening = useCallback(() => {
    micMutedRef.current = true;
    clearCommandTimers();
    commandBufferRef.current = '';
    srRef.current?.stop();
    whisperRef.current?.stop();
    micGateRef.current?.stop();
    if (statusRef.current.phase === 'capturing_command') {
      busyRef.current = false;
    }
    publishStatus({
      micMuted: true,
      phase:
        statusRef.current.phase === 'executing' || statusRef.current.phase === 'speaking'
          ? statusRef.current.phase
          : 'listening_wake',
      lastHeard: undefined,
    });
    vaLog('mic_paused');
  }, [clearCommandTimers, publishStatus]);

  const resumeMicListening = useCallback(async () => {
    if (!settingsRef.current.enabled) return;
    micMutedRef.current = false;
    publishStatus({ micMuted: false, phase: 'listening_wake', lastError: undefined });
    vaLog('mic_resumed');
    if (!micGateRef.current) micGateRef.current = new SpeakerMicGate();
    void micGateRef.current.start();
    if (srRef.current) {
      srRef.current.start();
      return;
    }
    if (whisperRef.current) {
      await whisperRef.current.start();
      return;
    }
    // Движки могли быть сброшены — пересоздаём как при старте
    if (isWebSpeechAvailable()) {
      const sr = new ContinuousSpeechRecognition(settingsRef.current.language, {
        onPartial: (t) => onSpeechTextRef.current(t, false),
        onFinal: (t) => onSpeechTextRef.current(t, true),
        onError: (err) => {
          vaWarn('sr_error', { error: err });
          publishStatus({ lastError: err });
        },
      });
      srRef.current = sr;
      sr.start();
      publishStatus({ engine: 'webspeech' });
      return;
    }
    const whisper = new WhisperFallbackListener(
      (t) => onSpeechTextRef.current(t, true),
      (err) => {
        vaWarn('whisper_error', { error: err });
        publishStatus({ lastError: err });
      },
    );
    whisperRef.current = whisper;
    const ok = await whisper.start();
    if (ok) publishStatus({ engine: 'whisper' });
  }, [publishStatus]);

  const toggleMicListening = useCallback(() => {
    if (!settingsRef.current.enabled) return;
    if (micMutedRef.current) {
      void resumeMicListening();
      depsRef.current.showNotification('info', 'Микрофон снова слушает');
    } else {
      pauseMicListening();
      depsRef.current.showNotification('info', 'Микрофон на паузе');
    }
  }, [pauseMicListening, resumeMicListening]);

  const handleSpeechText = useCallback(
    async (text: string, isFinal: boolean) => {
      if (!settingsRef.current.enabled) return;
      if (micMutedRef.current) return;

      if (looksLikeNoiseTranscript(text)) {
          vaLog('ignored_noise_text', { text: text.slice(0, 80), isFinal });
          return;
        }
        const gate = micGateRef.current;
        if (gate?.active && !gate.hadRecentSpeech()) {
          vaLog('ignored_noise_floor', { text: text.slice(0, 80), isFinal });
          return;
        }

        const phase = statusRef.current.phase;
        publishStatus({ lastHeard: text });

        // Пока TTS играет — глушим mic (иначе эхо → barge-in → тишина)
        if (isMicMutedForTts()) {
          vaLog('heard_while_tts_muted', { text: text.slice(0, 80), isFinal });
          return;
        }

        // Barge-in только когда уже звучит ответ. Пока LLM думает, хвост той же фразы
        // нельзя считать новой командой.
        if (isLiveTtsSpeaking() && isFinal && text.trim().length >= 5) {
          const heardNorm = normalizeSpeechText(text);
          const cmdNorm = normalizeSpeechText(lastCommandRef.current);
          if (
            cmdNorm &&
            (heardNorm === cmdNorm || cmdNorm.includes(heardNorm) || heardNorm.includes(cmdNorm))
          ) {
            vaLog('ignored_command_echo', { text: text.slice(0, 80) });
            return;
          }
          const sinceSpeak = Date.now() - (speakStartedAtRef.current || 0);
          if (sinceSpeak > BARGE_IN_GRACE_MS) {
            if (!(await verifyOwnerVoice())) return;
            doBargeIn(text);
            return;
          }
          vaLog('heard_during_grace', { text, isFinal });
          return;
        }

        if (
          (phase === 'speaking' || phase === 'executing' || liveAskRef.current) &&
          !isLiveTtsSpeaking()
        ) {
          vaLog('ignored_while_thinking', { text: text.slice(0, 80), isFinal });
          return;
        }

        if (busyRef.current && phase !== 'capturing_command') return;

        vaLog(isFinal ? 'heard_final' : 'heard', { text, phase });

        if (phase === 'listening_wake' || phase === 'idle') {
          const hit = detectWakeWord(text, settingsRef.current.wakeWord);
          if (!hit.matched) {
            if (isFinal) {
              vaLog('waiting_wake', {
                text,
                wakeWord: settingsRef.current.wakeWord,
              });
            }
            return;
          }
          if (!(await verifyOwnerVoice())) return;
          if (hit.remainder) {
            beginCaptureRef.current(hit.remainder);
            return;
          }
          beginCaptureRef.current('');
          return;
        }

        if (phase === 'capturing_command') {
          const hit = detectWakeWord(text, settingsRef.current.wakeWord);
          const piece = hit.matched ? hit.remainder : text;
          if (!piece.trim()) return;
          commandBufferRef.current = piece.trim();
          publishStatus({ lastHeard: commandBufferRef.current });
          vaLog('capture_buffer', { text: commandBufferRef.current, isFinal });
          if (commandTimerRef.current) clearTimeout(commandTimerRef.current);
          commandTimerRef.current = setTimeout(() => {
            const buf = commandBufferRef.current.trim();
            if (!buf) return;
            // «открой» без объекта — ждём продолжение до COMMAND_MAX_MS.
            if (looksLikeIncompleteVoiceCommand(buf)) {
              vaLog('capture_wait_incomplete', { text: buf });
              return;
            }
            void runCommandRef.current(buf);
          }, isFinal ? COMMAND_FINAL_MS : COMMAND_IDLE_MS);
        }
    },
    [doBargeIn, publishStatus, verifyOwnerVoice],
  );

  const onSpeechText = useCallback((text: string, isFinal: boolean) => {
    speechQueueRef.current = speechQueueRef.current
      .then(() => handleSpeechText(text, isFinal))
      .catch(() => undefined);
  }, [handleSpeechText]);

  const onSpeechTextRef = useRef(onSpeechText);
  onSpeechTextRef.current = onSpeechText;

  const stopEngines = useCallback(() => {
    liveAskRef.current?.abort();
    liveAskRef.current = null;
    srRef.current?.abort();
    srRef.current = null;
    whisperRef.current?.stop();
    whisperRef.current = null;
    micGateRef.current?.stop();
    micGateRef.current = null;
    clearCommandTimers();
    stopVoiceAssistantSpeech();
    busyRef.current = false;
  }, [clearCommandTimers]);

  useEffect(() => {
    const onChange = () => setSettings(loadVoiceAssistantSettings());
    window.addEventListener(VOICE_ASSISTANT_SETTINGS_CHANGED, onChange);
    return () => window.removeEventListener(VOICE_ASSISTANT_SETTINGS_CHANGED, onChange);
  }, []);

  useEffect(() => {
    const onVoiceId = () => {
      void fetchVoiceIdStatus().then((st) => {
        voiceEnrolledRef.current = st.enrolled;
      });
    };
    window.addEventListener(VOICE_ASSISTANT_VOICE_ID_CHANGED, onVoiceId);
    return () => window.removeEventListener(VOICE_ASSISTANT_VOICE_ID_CHANGED, onVoiceId);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const start = async () => {
      stopEngines();
      micMutedRef.current = false;
      if (!settings.enabled) {
        publishStatus({ phase: 'idle', engine: 'none', micMuted: false });
        vaLog('disabled');
        return;
      }

      await unlockAudioPlayback();
      if (cancelled) return;

      const voiceStatus = await fetchVoiceIdStatus();
      if (cancelled) return;
      voiceEnrolledRef.current = voiceStatus.enrolled;
      const gate = new SpeakerMicGate();
      micGateRef.current = gate;
      await gate.start();
      if (cancelled) {
        gate.stop();
        return;
      }

      const tts = await fetchVaTtsStatus();
      if (cancelled) return;
      sileroOkRef.current = tts.available;
      const effectiveTts =
        settings.ttsEngine === 'omnivoice'
          ? 'omnivoice'
          : settings.ttsEngine === 'silero' && tts.available
            ? 'silero'
            : settings.ttsEngine === 'browser' || settings.ttsEngine === 'auto'
              ? 'browser'
              : tts.available
                ? 'silero'
                : 'browser';
      publishStatus({
        sileroBlocked: tts.blocked,
        ttsEngine: effectiveTts as VoiceAssistantStatus['ttsEngine'],
      });
      if (tts.blocked && settings.ttsEngine === 'silero') {
        depsRef.current.showNotification(
          'warning',
          tts.hint || 'Silero TTS недоступен — используется голос браузера',
        );
      }
      if (settings.ttsEngine === 'omnivoice' && !tts.omnivoice?.available) {
        depsRef.current.showNotification(
          'warning',
          tts.omnivoice?.hint ||
            'OmniVoice недоступен. Запустите: docker compose up -d omnivoice-service',
        );
      }
      if (settings.ttsEngine === 'omnivoice') {
        const profile = await fetchVoiceProfile();
        if (cancelled) return;
        if (!profile.exists) {
          depsRef.current.showNotification(
            'warning',
            'Образец голоса для OmniVoice не найден. Запишите голос в настройках.',
          );
        }
      }

      vaLog('starting', {
        wakeWord: settings.wakeWord,
        language: settings.language,
        webSpeech: isWebSpeechAvailable(),
        silero: tts.available,
        ttsEngine: effectiveTts,
        voice: settings.voiceSpeaker,
      });
      appendVaHistory('system', `Помощник включён (TTS: ${effectiveTts})`, 'info');

      if (isWebSpeechAvailable()) {
        const sr = new ContinuousSpeechRecognition(settings.language, {
          onPartial: (t) => onSpeechTextRef.current(t, false),
          onFinal: (t) => onSpeechTextRef.current(t, true),
          onError: (err) => {
            vaWarn('sr_error', { error: err });
            if (err === 'not-allowed' || err === 'service-not-allowed') {
              depsRef.current.showNotification(
                'error',
                'Нет доступа к микрофону для голосового помощника',
              );
              updateVoiceAssistantSettings({ enabled: false });
              return;
            }
            publishStatus({ lastError: err });
          },
          onStart: () => vaLog('sr_started'),
          onEnd: () => vaLog('sr_ended_restart'),
        });
        if (cancelled) return;
        srRef.current = sr;
        if (sr.start()) {
          publishStatus({
            phase: 'listening_wake',
            engine: 'webspeech',
            lastError: undefined,
            micMuted: false,
          });
          vaLog('listening', { engine: 'webspeech', wakeWord: settings.wakeWord });
          if (pendingHotkeyActivateRef.current) {
            pendingHotkeyActivateRef.current = false;
            beginCaptureRef.current('');
            depsRef.current.showNotification('info', 'Слушаю команду…');
          } else {
            depsRef.current.showNotification(
              'info',
              `Голосовой помощник слушает. Скажите «${settings.wakeWord}»`,
            );
          }
          return;
        }
      }

      const whisper = new WhisperFallbackListener(
        (t) => onSpeechTextRef.current(t, true),
        (err) => {
          vaWarn('whisper_error', { error: err });
          publishStatus({ lastError: err });
          if (/микрофон|NotAllowed|Permission/i.test(err)) {
            depsRef.current.showNotification('error', 'Нет доступа к микрофону');
            updateVoiceAssistantSettings({ enabled: false });
          }
        },
      );
      if (cancelled) return;
      whisperRef.current = whisper;
      const ok = await whisper.start();
      if (cancelled) return;
      if (ok) {
        publishStatus({
          phase: 'listening_wake',
          engine: 'whisper',
          lastError: undefined,
          micMuted: false,
        });
        vaLog('listening', { engine: 'whisper', wakeWord: settings.wakeWord });
        if (pendingHotkeyActivateRef.current) {
          pendingHotkeyActivateRef.current = false;
          beginCaptureRef.current('');
          depsRef.current.showNotification('info', 'Слушаю команду…');
        }
      } else {
        pendingHotkeyActivateRef.current = false;
        publishStatus({ phase: 'idle', engine: 'none', micMuted: false });
        updateVoiceAssistantSettings({ enabled: false });
      }
    };

    void start();
    return () => {
      cancelled = true;
      stopEngines();
    };
  }, [settings.enabled, settings.language, settings.wakeWord, stopEngines, publishStatus]);

  useEffect(() => {
    const onActivate = () => {
      void unlockAudioPlayback();
      vaLog('hotkey_activate');
      if (!settingsRef.current.enabled) {
        pendingHotkeyActivateRef.current = true;
        micMutedRef.current = false;
        updateVoiceAssistantSettings({ enabled: true });
        return;
      }
      if (micMutedRef.current) {
        void resumeMicListening().then(() => {
          beginCaptureRef.current('');
          depsRef.current.showNotification('info', 'Слушаю команду…');
        });
        return;
      }
      if (statusRef.current.phase === 'capturing_command') {
        depsRef.current.showNotification('info', 'Уже слушаю команду');
        return;
      }
      if (busyRef.current && !isLiveTtsSpeaking() && !liveAskRef.current) return;
      if (isLiveTtsSpeaking() || liveAskRef.current) {
        bargeInStopAll();
        liveAskRef.current?.abort();
        liveAskRef.current = null;
        stopVoiceAssistantSpeech();
      }
      beginCaptureRef.current('');
      depsRef.current.showNotification('info', 'Слушаю команду…');
    };
    const onDeactivate = () => {
      vaLog('hotkey_deactivate');
      pendingHotkeyActivateRef.current = false;
      if (!settingsRef.current.enabled) {
        depsRef.current.showNotification('info', 'Голосовой помощник уже выключен');
        return;
      }
      liveAskRef.current?.abort();
      liveAskRef.current = null;
      bargeInStopAll();
      stopVoiceAssistantSpeech();
      clearCommandTimers();
      busyRef.current = false;
      updateVoiceAssistantSettings({ enabled: false });
      publishStatus({ phase: 'idle', lastError: undefined });
      depsRef.current.showNotification('info', 'Голосовой помощник выключен');
    };
    window.addEventListener(ASTRA_ACTIVATE_VOICE_ASSISTANT, onActivate);
    window.addEventListener(ASTRA_DEACTIVATE_VOICE_ASSISTANT, onDeactivate);
    return () => {
      window.removeEventListener(ASTRA_ACTIVATE_VOICE_ASSISTANT, onActivate);
      window.removeEventListener(ASTRA_DEACTIVATE_VOICE_ASSISTANT, onDeactivate);
    };
  }, [clearCommandTimers, publishStatus, resumeMicListening]);

  useEffect(() => {
    const onVis = () => {
      if (!settingsRef.current.enabled) return;
      if (document.hidden) {
        vaLog('tab_hidden_pause');
        // Микрофон на скрытой вкладке глушим, а уже идущий ответ не обрываем:
        // MCP на локальной 4B-модели отвечает минутами, и abort давал пустой итог.
        srRef.current?.stop();
        whisperRef.current?.stop();
        micGateRef.current?.stop();
      } else if (!micMutedRef.current) {
        vaLog('tab_visible_resume');
        if (!micGateRef.current) micGateRef.current = new SpeakerMicGate();
        void micGateRef.current.start();
        if (srRef.current) srRef.current.start();
        else if (whisperRef.current) void whisperRef.current.start();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  return (
    <VoiceAssistantStatusChip
      status={status}
      enabled={settings.enabled}
      onToggleMic={toggleMicListening}
    />
  );
}
