export type CodingPendingAction = 'write' | 'edit' | 'delete' | 'patch';

export interface CodingPendingChange {
  id: string;
  workspace: string;
  path: string;
  action: CodingPendingAction;
  content: string | null;
  oldContent?: string | null;
  diff?: string | null;
  timestamp: number;
}
