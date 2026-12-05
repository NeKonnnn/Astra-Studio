import { authFetch, getApiUrl, getAuthFetchHeaders } from '../config/api';

export interface CodingAgentStatus {
  enabled: boolean;
  max_rounds: number;
  max_tool_calls: number;
  bash_timeout_sec: number;
  allowed_roots: string[];
  default_workspace?: string | null;
  tools: string[];
  plan_allowed_tools: string[];
  mutating_tools: string[];
}

export interface WorkspacePreset {
  id: string;
  label: string;
  path: string;
  host_hint?: string | null;
  ok: boolean;
  error?: string | null;
}

export interface CodingWorkspacesResponse {
  default_workspace?: string | null;
  presets: WorkspacePreset[];
  path_aliases: Record<string, string>;
}

export interface WorkspaceValidationResult {
  ok: boolean;
  path?: string | null;
  error?: string | null;
}

function jsonHeaders(): HeadersInit {
  return getAuthFetchHeaders({ 'Content-Type': 'application/json' });
}

async function codingFetch(path: string, init?: RequestInit): Promise<Response> {
  // credentials: 'include' обязателен — JWT привязан к cookie сессии браузера.
  return authFetch(getApiUrl(path), {
    ...init,
    headers: init?.headers || jsonHeaders(),
  });
}

export async function fetchCodingAgentStatus(): Promise<CodingAgentStatus> {
  const resp = await codingFetch('/api/coding-agent/status', { headers: getAuthFetchHeaders() });
  if (!resp.ok) throw new Error(`status ${resp.status}`);
  return resp.json();
}

export async function fetchCodingWorkspaces(): Promise<CodingWorkspacesResponse> {
  const resp = await codingFetch('/api/coding-agent/workspaces', { headers: getAuthFetchHeaders() });
  if (!resp.ok) throw new Error(`status ${resp.status}`);
  return resp.json();
}

export async function validateCodingWorkspace(path: string): Promise<WorkspaceValidationResult> {
  const resp = await codingFetch('/api/coding-agent/validate-workspace', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ path }),
  });
  if (!resp.ok) throw new Error(`status ${resp.status}`);
  return resp.json();
}

export interface CodingFsEntry {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size?: number | null;
}

export interface CodingFsListResult {
  ok: boolean;
  workspace?: string;
  path?: string;
  entries?: CodingFsEntry[];
  truncated?: boolean;
  error?: string;
}

export interface CodingFsReadResult {
  ok: boolean;
  workspace?: string;
  path?: string;
  content?: string;
  offset?: number;
  line_count?: number;
  returned_lines?: number;
  truncated?: boolean;
  size?: number;
  binary?: boolean;
  error?: string;
}

export async function listCodingFs(
  workspace: string,
  path: string = '.',
): Promise<CodingFsListResult> {
  const qs = new URLSearchParams({ workspace, path });
  const resp = await codingFetch(`/api/coding-agent/fs/list?${qs}`, {
    headers: getAuthFetchHeaders(),
  });
  if (!resp.ok) throw new Error(`status ${resp.status}`);
  return resp.json();
}

export async function readCodingFs(
  workspace: string,
  path: string,
  opts?: { offset?: number; limit?: number },
): Promise<CodingFsReadResult> {
  const qs = new URLSearchParams({ workspace, path });
  if (opts?.offset != null) qs.set('offset', String(opts.offset));
  if (opts?.limit != null) qs.set('limit', String(opts.limit));
  const resp = await codingFetch(`/api/coding-agent/fs/read?${qs}`, {
    headers: getAuthFetchHeaders(),
  });
  if (!resp.ok) throw new Error(`status ${resp.status}`);
  return resp.json();
}

export async function writeCodingFs(
  workspace: string,
  path: string,
  content: string,
): Promise<{ ok: boolean; path?: string; error?: string }> {
  const resp = await codingFetch('/api/coding-agent/fs/write', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ workspace, path, content }),
  });
  if (!resp.ok) throw new Error(`status ${resp.status}`);
  return resp.json();
}

export async function deleteCodingFs(
  workspace: string,
  path: string,
): Promise<{ ok: boolean; path?: string; error?: string }> {
  const resp = await codingFetch('/api/coding-agent/fs/delete', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ workspace, path }),
  });
  if (!resp.ok) throw new Error(`status ${resp.status}`);
  return resp.json();
}

export interface CodingGitStatus {
  ok: boolean;
  is_repo?: boolean;
  workspace?: string;
  branch?: string | null;
  dirty_count?: number;
  dirty_paths?: string[];
  remote?: string | null;
  error?: string;
}

export async function fetchCodingGitStatus(workspace: string): Promise<CodingGitStatus> {
  const qs = new URLSearchParams({ workspace });
  const resp = await codingFetch(`/api/coding-agent/fs/git-status?${qs}`, {
    headers: getAuthFetchHeaders(),
  });
  if (!resp.ok) throw new Error(`status ${resp.status}`);
  return resp.json();
}

export async function fetchCodingGitDiff(
  workspace: string,
  opts?: { staged?: boolean; path?: string },
): Promise<{ ok: boolean; diff?: string; error?: string }> {
  const qs = new URLSearchParams({ workspace });
  if (opts?.staged) qs.set('staged', 'true');
  if (opts?.path) qs.set('path', opts.path);
  const resp = await codingFetch(`/api/coding-agent/fs/git-diff?${qs}`, {
    headers: getAuthFetchHeaders(),
  });
  if (!resp.ok) throw new Error(`status ${resp.status}`);
  return resp.json();
}

export async function commitCodingGit(
  workspace: string,
  message: string,
  addAll: boolean = true,
): Promise<{ ok: boolean; output?: string; error?: string }> {
  const resp = await codingFetch('/api/coding-agent/fs/git-commit', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ workspace, message, add_all: addAll }),
  });
  if (!resp.ok) throw new Error(`status ${resp.status}`);
  return resp.json();
}

export interface CodingGitHubStatus {
  ok: boolean;
  connected?: boolean;
  username?: string | null;
  token_masked?: string | null;
  error?: string;
}

export async function fetchCodingGitHubStatus(): Promise<CodingGitHubStatus> {
  const resp = await codingFetch('/api/coding-agent/github/status', {
    headers: getAuthFetchHeaders(),
  });
  if (!resp.ok) throw new Error(`status ${resp.status}`);
  return resp.json();
}

export async function connectCodingGitHub(
  token: string,
  username: string = '',
): Promise<CodingGitHubStatus> {
  const resp = await codingFetch('/api/coding-agent/github/connect', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ token, username }),
  });
  if (!resp.ok) throw new Error(`status ${resp.status}`);
  return resp.json();
}

export async function disconnectCodingGitHub(): Promise<CodingGitHubStatus> {
  const resp = await codingFetch('/api/coding-agent/github/connect', {
    method: 'DELETE',
    headers: getAuthFetchHeaders(),
  });
  if (!resp.ok) throw new Error(`status ${resp.status}`);
  return resp.json();
}

export async function cloneCodingGitHubRepo(
  repoUrl: string,
  targetDir: string,
): Promise<{ ok: boolean; workspace?: string; remote?: string; error?: string; output?: string }> {
  const resp = await codingFetch('/api/coding-agent/github/clone', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ repo_url: repoUrl, target_dir: targetDir }),
  });
  if (!resp.ok) throw new Error(`status ${resp.status}`);
  return resp.json();
}

export async function pullCodingGit(
  workspace: string,
): Promise<{ ok: boolean; output?: string; error?: string }> {
  const resp = await codingFetch('/api/coding-agent/fs/git-pull', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ workspace }),
  });
  if (!resp.ok) throw new Error(`status ${resp.status}`);
  return resp.json();
}

export async function pushCodingGit(
  workspace: string,
): Promise<{ ok: boolean; output?: string; error?: string; branch?: string }> {
  const resp = await codingFetch('/api/coding-agent/fs/git-push', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ workspace }),
  });
  if (!resp.ok) throw new Error(`status ${resp.status}`);
  return resp.json();
}

export async function execCodingCommand(
  workspace: string,
  command: string,
  timeoutSec: number = 60,
): Promise<{ ok: boolean; output?: string; exit_code?: number; error?: string }> {
  const resp = await codingFetch('/api/coding-agent/fs/exec', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ workspace, command, timeout_sec: timeoutSec }),
  });
  if (!resp.ok) throw new Error(`status ${resp.status}`);
  return resp.json();
}
