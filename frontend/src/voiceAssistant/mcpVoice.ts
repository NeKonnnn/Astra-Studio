import { fetchMcpServers } from '../mcp/api';
import {
  getMcpToolIdsForChat,
  parseMcpServerIdFromToolId,
  toggleMcpServerForChat,
} from '../mcp/selectionStorage';
import { stripCommandFillers } from './commandMatch';
import { normalizeSpeechText } from './wakeWord';

const TASK_WITH_MCP =
  /^(.*?)\s+(?:с\s+помощью|при\s+помощи|через|используя)\s+mcp(?:\s+сервер(?:а)?)?\s+(.+)$/;

const BARE_MCP_VERB =
  /^(?:используй|включи|подключи|выключи|отключи|открой|выбери)$/;

function fuzzyIncludes(haystack: string, needle: string): boolean {
  const h = normalizeSpeechText(haystack);
  const n = normalizeSpeechText(needle);
  if (!n) return false;
  return h.includes(n) || n.includes(h);
}

function joinSpokenNames(names: string[]): string {
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} и ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} и ${names[names.length - 1]}`;
}

function serverLabel(server: { id: string; display_name?: string }): string {
  return (server.display_name || server.id || '').trim() || server.id;
}

/** «сделай задачу X с помощью MCP Y» → задача и имя сервера. */
export function extractMcpTask(raw: string): { task: string; server: string } | null {
  const text = stripCommandFillers(raw);
  if (!text) return null;
  const match = TASK_WITH_MCP.exec(text);
  if (!match) return null;
  let task = (match[1] || '').trim();
  const server = (match[2] || '').trim();
  task = task.replace(/^(?:сделай|сделать|выполни|выполнить|реши)\s+задачу\s+/, '').trim() || task;
  if (!task || !server) return null;
  if (BARE_MCP_VERB.test(task)) return null;
  return { task, server };
}

export async function resolveMcpServerId(serverQuery: string): Promise<string | null> {
  const q = normalizeSpeechText(serverQuery);
  if (!q) return null;
  try {
    const servers = await fetchMcpServers();
    const exact = servers.find(
      (s) =>
        normalizeSpeechText(s.id) === q ||
        normalizeSpeechText(s.display_name || '') === q,
    );
    if (exact) return exact.id;
    const fuzzy = servers.find(
      (s) => fuzzyIncludes(s.id, q) || fuzzyIncludes(s.display_name || '', q),
    );
    return fuzzy?.id || null;
  } catch {
    return null;
  }
}

export async function describeMcpForVoice(chatId: string | null): Promise<string> {
  try {
    const servers = await fetchMcpServers();
    const configured = servers.filter((s) => s.enabled !== false);
    const enabledIds = new Set(
      (chatId ? getMcpToolIdsForChat(chatId) : [])
        .map((id) => parseMcpServerIdFromToolId(id))
        .filter((id): id is string => Boolean(id)),
    );
    const enabledNames = configured
      .filter((s) => enabledIds.has(s.id))
      .map(serverLabel);
    const availableNames = configured.map(serverLabel);
    if (enabledNames.length) {
      return `В этом чате включены MCP: ${joinSpokenNames(enabledNames)}.`;
    }
    if (availableNames.length) {
      return `В этом чате MCP не включены. Доступны: ${joinSpokenNames(availableNames)}.`;
    }
    return 'Настроенных MCP серверов нет.';
  } catch {
    return 'Не удалось получить список MCP.';
  }
}

export async function enableMcpServerForVoiceChat(
  chatId: string,
  serverQuery: string,
): Promise<{ ok: true; serverId: string; toolIds: string[] } | { ok: false; confirmPhrase: string }> {
  const serverId = await resolveMcpServerId(serverQuery);
  if (!serverId) {
    return { ok: false, confirmPhrase: 'MCP сервер не найден' };
  }
  toggleMcpServerForChat(chatId, serverId, true);
  return { ok: true, serverId, toolIds: getMcpToolIdsForChat(chatId) };
}
