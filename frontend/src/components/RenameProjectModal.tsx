import React, { useEffect, useState } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Button,
  IconButton,
  Typography,
  InputAdornment,
  useTheme,
} from '@mui/material';
import {
  Close as CloseIcon,
  Cancel as ClearIcon,
} from '@mui/icons-material';
import type { Project } from '../contexts/AppContext';

export interface RenameProjectModalProps {
  open: boolean;
  onClose: () => void;
  project: Project | null;
  onSave: (projectId: string, name: string) => void;
}

export default function RenameProjectModal({
  open,
  onClose,
  project,
  onSave,
}: RenameProjectModalProps) {
  const theme = useTheme();
  const isDarkMode = theme.palette.mode === 'dark';
  const [name, setName] = useState('');

  useEffect(() => {
    if (open && project) {
      setName(project.name);
    }
  }, [open, project]);

  if (!project) return null;

  const trimmed = name.trim();
  const canConfirm = Boolean(trimmed) && trimmed !== project.name;

  const handleConfirm = () => {
    if (!canConfirm) return;
    onSave(project.id, trimmed);
    onClose();
  };

  const fieldBorder = isDarkMode ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.23)';
  const textColor = isDarkMode ? 'white' : '#333';

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="xs"
      fullWidth
      PaperProps={{
        sx: {
          backgroundColor: isDarkMode ? '#2a2a2a' : '#ffffff',
          borderRadius: 3,
          color: textColor,
        },
      }}
    >
      <DialogTitle
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          pb: 1.5,
          pt: 2.5,
          px: 3,
        }}
      >
        <Typography variant="h6" fontWeight={600} sx={{ color: textColor, fontSize: '1.15rem' }}>
          Изменить название проекта
        </Typography>
        <IconButton onClick={onClose} size="small" aria-label="Закрыть" sx={{ color: textColor }}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </DialogTitle>

      <DialogContent sx={{ px: 3, pt: 1, pb: 1 }}>
        <TextField
          autoFocus
          fullWidth
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleConfirm();
            }
          }}
          InputProps={{
            endAdornment: name ? (
              <InputAdornment position="end">
                <IconButton
                  size="small"
                  aria-label="Очистить"
                  onClick={() => setName('')}
                  edge="end"
                  sx={{ color: isDarkMode ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.4)' }}
                >
                  <ClearIcon sx={{ fontSize: 18 }} />
                </IconButton>
              </InputAdornment>
            ) : undefined,
          }}
          sx={{
            '& .MuiOutlinedInput-root': {
              borderRadius: 2,
              color: textColor,
              '& fieldset': { borderColor: fieldBorder },
              '&:hover fieldset': { borderColor: isDarkMode ? 'rgba(255,255,255,0.4)' : 'rgba(0,0,0,0.4)' },
              '&.Mui-focused fieldset': { borderColor: isDarkMode ? 'rgba(255,255,255,0.6)' : 'rgba(0,0,0,0.6)' },
            },
          }}
        />
      </DialogContent>

      <DialogActions sx={{ px: 3, pb: 2.5, pt: 2, gap: 1.5 }}>
        <Button
          onClick={onClose}
          sx={{
            textTransform: 'none',
            borderRadius: 2,
            px: 2.5,
            color: textColor,
            border: `1px solid ${fieldBorder}`,
            '&:hover': {
              borderColor: isDarkMode ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.4)',
              backgroundColor: isDarkMode ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.04)',
            },
          }}
        >
          Отменить
        </Button>
        <Button
          onClick={handleConfirm}
          disabled={!canConfirm}
          variant="contained"
          disableElevation
          sx={{
            textTransform: 'none',
            borderRadius: 2,
            px: 2.5,
            bgcolor: canConfirm
              ? isDarkMode
                ? 'rgba(255,255,255,0.85)'
                : 'rgba(0,0,0,0.85)'
              : isDarkMode
                ? 'rgba(255,255,255,0.18)'
                : 'rgba(0,0,0,0.12)',
            color: canConfirm
              ? isDarkMode
                ? '#1a1a1a'
                : '#fff'
              : isDarkMode
                ? 'rgba(255,255,255,0.35)'
                : 'rgba(0,0,0,0.35)',
            '&:hover': {
              bgcolor: canConfirm
                ? isDarkMode
                  ? 'rgba(255,255,255,0.95)'
                  : 'rgba(0,0,0,0.95)'
                : isDarkMode
                  ? 'rgba(255,255,255,0.18)'
                  : 'rgba(0,0,0,0.12)',
            },
            '&.Mui-disabled': {
              bgcolor: isDarkMode ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.12)',
              color: isDarkMode ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.35)',
            },
          }}
        >
          Подтвердить
        </Button>
      </DialogActions>
    </Dialog>
  );
}
