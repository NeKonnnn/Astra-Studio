import { fetchCodingWorkspaces } from './api';

const GLOBAL_WORKSPACE_KEY = 'astrachat_coding_default_workspace';

export function getGlobalDefaultWorkspace(): string {
  try {
    return localStorage.getItem(GLOBAL_WORKSPACE_KEY) || '';
  } catch {
    return '';
  }
}

export function setGlobalDefaultWorkspace(path: string): void {
  try {
    const text = (path || '').trim();
    if (!text) localStorage.removeItem(GLOBAL_WORKSPACE_KEY);
    else localStorage.setItem(GLOBAL_WORKSPACE_KEY, text);
    window.dispatchEvent(new CustomEvent('astrachatCodingWorkspaceChanged'));
  } catch {
    /* ignore */
  }
}

/** Проект → глобальный default → undefined (backend подставит default_workspace). */
export function resolveWorkspaceForChat(projectPath?: string | null): string | undefined {
  const fromProject = (projectPath || '').trim();
  if (fromProject) return fromProject;
  const global = getGlobalDefaultWorkspace().trim();
  return global || undefined;
}

/**
 * Для Open file / Coding browser: локальный путь или default с сервера.
 * Кэширует успешный server default в localStorage.
 */
export async function resolveWorkspaceForOpen(
  projectPath?: string | null,
  hint?: string | null,
): Promise<string | undefined> {
  const hinted = String(hint || '').trim();
  if (hinted) {
    setGlobalDefaultWorkspace(hinted);
    return hinted;
  }
  const local = resolveWorkspaceForChat(projectPath);
  if (local) return local;
  try {
    const data = await fetchCodingWorkspaces();
    const fromDefault = String(data.default_workspace || '').trim();
    if (fromDefault) {
      setGlobalDefaultWorkspace(fromDefault);
      return fromDefault;
    }
    const preset = (data.presets || []).find((p) => p.ok && p.path);
    const fromPreset = String(preset?.path || '').trim();
    if (fromPreset) {
      setGlobalDefaultWorkspace(fromPreset);
      return fromPreset;
    }
  } catch {
    /* ignore */
  }
  return undefined;
}
