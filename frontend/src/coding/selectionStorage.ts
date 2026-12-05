const CODING_MODE_KEY = 'astrachat_coding_mode';
const PLAN_MODE_KEY = 'astrachat_coding_plan_mode';
const REVIEW_MODE_KEY = 'astrachat_coding_review_mode';
const BASH_APPROVAL_KEY = 'astrachat_coding_bash_approval';
const ALLOW_MCP_KEY = 'astrachat_coding_allow_mcp';

function chatKey(base: string, chatId: string | null | undefined): string {
  return chatId ? `${base}:${chatId}` : base;
}

export function isCodingModeEnabled(chatId?: string | null): boolean {
  try {
    return localStorage.getItem(chatKey(CODING_MODE_KEY, chatId)) === 'true';
  } catch {
    return false;
  }
}

export function setCodingModeEnabled(chatId: string | null | undefined, enabled: boolean): void {
  try {
    localStorage.setItem(chatKey(CODING_MODE_KEY, chatId), enabled ? 'true' : 'false');
  } catch {}
}

export function isCodingPlanModeEnabled(chatId?: string | null): boolean {
  try {
    return localStorage.getItem(chatKey(PLAN_MODE_KEY, chatId)) === 'true';
  } catch {
    return false;
  }
}

export function setCodingPlanModeEnabled(chatId: string | null | undefined, enabled: boolean): void {
  try {
    localStorage.setItem(chatKey(PLAN_MODE_KEY, chatId), enabled ? 'true' : 'false');
  } catch {}
}

/**
 * Legacy Review toggle. Staging теперь всегда включён в BUILD на backend;
 * флаг оставлен для совместимости UI (по умолчанию ON).
 */
export function isCodingReviewModeEnabled(chatId?: string | null): boolean {
  try {
    const raw = localStorage.getItem(chatKey(REVIEW_MODE_KEY, chatId));
    if (raw === null) return true;
    return raw === 'true';
  } catch {
    return true;
  }
}

export function setCodingReviewModeEnabled(chatId: string | null | undefined, enabled: boolean): void {
  try {
    localStorage.setItem(chatKey(REVIEW_MODE_KEY, chatId), enabled ? 'true' : 'false');
  } catch {}
}

/**
 * Bash HITL. Default ON (safe). Explicit 'false' disables.
 * Independent from Review: can approve bash while auto-applying file writes.
 */
export function isCodingBashApprovalEnabled(chatId?: string | null): boolean {
  try {
    const raw = localStorage.getItem(chatKey(BASH_APPROVAL_KEY, chatId));
    if (raw === null) return true;
    return raw === 'true';
  } catch {
    return true;
  }
}

export function setCodingBashApprovalEnabled(chatId: string | null | undefined, enabled: boolean): void {
  try {
    localStorage.setItem(chatKey(BASH_APPROVAL_KEY, chatId), enabled ? 'true' : 'false');
  } catch {}
}

/** Keep selected MCP tools available while Coding is on. Default ON. */
export function isCodingAllowMcpEnabled(chatId?: string | null): boolean {
  try {
    const raw = localStorage.getItem(chatKey(ALLOW_MCP_KEY, chatId));
    if (raw === null) return true;
    return raw === 'true';
  } catch {
    return true;
  }
}

export function setCodingAllowMcpEnabled(chatId: string | null | undefined, enabled: boolean): void {
  try {
    localStorage.setItem(chatKey(ALLOW_MCP_KEY, chatId), enabled ? 'true' : 'false');
  } catch {}
}

/** Включить Coding при открытии панели шестерёнки (чтобы не забыть переключатель). */
export function enableCodingFromGearPanel(chatId: string | null | undefined): void {
  setCodingModeEnabled(chatId, true);
  window.dispatchEvent(new CustomEvent('astrachatCodingSelectionChanged'));
}
