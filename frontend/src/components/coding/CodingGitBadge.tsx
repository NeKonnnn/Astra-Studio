import React, { useEffect, useState } from 'react';
import { Chip, Tooltip } from '@mui/material';
import { AccountTree as BranchIcon } from '@mui/icons-material';
import { fetchCodingGitStatus, type CodingGitStatus } from '../../coding/api';

type CodingGitBadgeProps = {
  workspace: string;
  refreshToken?: number;
};

export default function CodingGitBadge({ workspace, refreshToken = 0 }: CodingGitBadgeProps) {
  const [status, setStatus] = useState<CodingGitStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchCodingGitStatus(workspace)
      .then((res) => {
        if (!cancelled) setStatus(res);
      })
      .catch(() => {
        if (!cancelled) setStatus({ ok: false, is_repo: false, error: 'git unavailable' });
      });
    return () => {
      cancelled = true;
    };
  }, [workspace, refreshToken]);

  if (!status?.ok || !status.is_repo) return null;

  const dirty = Number(status.dirty_count || 0);
  const label = dirty > 0 ? `${status.branch || '?'} · ${dirty}` : status.branch || 'git';
  const title =
    dirty > 0
      ? `${status.branch || 'branch'}\n${dirty} изменённых файлов` +
        (status.dirty_paths?.length ? `\n${status.dirty_paths.slice(0, 8).join('\n')}` : '')
      : `clean · ${status.branch || 'branch'}`;

  return (
    <Tooltip title={<span style={{ whiteSpace: 'pre-line' }}>{title}</span>}>
      <Chip
        size="small"
        icon={<BranchIcon sx={{ fontSize: '14px !important' }} />}
        label={label}
        color={dirty > 0 ? 'warning' : 'default'}
        variant={dirty > 0 ? 'filled' : 'outlined'}
        sx={{
          height: 22,
          maxWidth: 160,
          '& .MuiChip-label': {
            px: 0.75,
            fontSize: 11,
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          },
        }}
      />
    </Tooltip>
  );
}
