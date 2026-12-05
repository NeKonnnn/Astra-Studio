import React, { useState } from 'react';
import { Alert, Box, Button, Stack, Typography } from '@mui/material';

export type BashApprovalDecision = 'allow_once' | 'allow_session' | 'allow_always' | 'deny';

export type BashApprovalRequest = {
  approvalId: string;
  command: string;
  workspace?: string;
  chatId?: string | null;
};

type CodingBashApprovalCardProps = {
  request: BashApprovalRequest;
  onDecide: (decision: BashApprovalDecision) => void | Promise<void>;
};

export default function CodingBashApprovalCard({ request, onDecide }: CodingBashApprovalCardProps) {
  const [busy, setBusy] = useState(false);

  const decide = async (decision: BashApprovalDecision) => {
    setBusy(true);
    try {
      await onDecide(decision);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Alert
      severity="warning"
      sx={{
        alignItems: 'flex-start',
        '& .MuiAlert-message': { width: '100%' },
      }}
    >
      <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 0.5 }}>
        Разрешить bash?
      </Typography>
      <Typography
        component="pre"
        sx={{
          m: 0,
          mb: 1,
          p: 1,
          borderRadius: 1,
          bgcolor: (t) => (t.palette.mode === 'dark' ? 'rgba(0,0,0,0.25)' : 'rgba(0,0,0,0.04)'),
          fontSize: 12,
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
        }}
      >
        {request.command}
      </Typography>
      {request.workspace ? (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
          cwd: {request.workspace}
        </Typography>
      ) : null}
      <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
        <Button size="small" variant="contained" color="success" disabled={busy} onClick={() => void decide('allow_once')}>
          Allow once
        </Button>
        <Button size="small" variant="outlined" disabled={busy} onClick={() => void decide('allow_session')}>
          Session
        </Button>
        <Button size="small" variant="outlined" disabled={busy} onClick={() => void decide('allow_always')}>
          Always
        </Button>
        <Button size="small" color="error" disabled={busy} onClick={() => void decide('deny')}>
          Deny
        </Button>
      </Stack>
      <Box sx={{ mt: 0.75 }}>
        <Typography variant="caption" color="text.secondary">
          Review mode: bash ждёт подтверждения (как у Hermes).
        </Typography>
      </Box>
    </Alert>
  );
}
