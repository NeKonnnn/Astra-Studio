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
  useTheme,
} from '@mui/material';
import { Close as CloseIcon } from '@mui/icons-material';
import type { Project } from '../contexts/AppContext';

const MAX_INSTRUCTIONS = 1000;

export interface ProjectInstructionsModalProps {
  open: boolean;
  onClose: () => void;
  project: Project | null;
  onSave: (projectId: string, instructions: string) => void;
}

export default function ProjectInstructionsModal({
  open,
  onClose,
  project,
  onSave,
}: ProjectInstructionsModalProps) {
  const theme = useTheme();
  const isDarkMode = theme.palette.mode === 'dark';
  const [instructions, setInstructions] = useState('');

  useEffect(() => {
    if (open && project) {
      setInstructions(project.instructions || '');
    }
  }, [open, project]);

  if (!project) return null;

  const original = project.instructions || '';
  const canSave = instructions.trim() !== original.trim();

  const handleSave = () => {
    onSave(project.id, instructions.trim());
    onClose();
  };

  const fieldBorder = isDarkMode ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.23)';
  const textColor = isDarkMode ? 'white' : '#333';

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="sm"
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
          Инструкции
        </Typography>
        <IconButton onClick={onClose} size="small" aria-label="Закрыть" sx={{ color: textColor }}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </DialogTitle>

      <DialogContent sx={{ px: 3, pt: 1, pb: 0 }}>
        <TextField
          autoFocus
          fullWidth
          multiline
          minRows={10}
          maxRows={16}
          placeholder="Что ИИ должен знать об этом проекте? (например, конкретные правила, тон или форматирование)"
          value={instructions}
          onChange={(e) => {
            if (e.target.value.length <= MAX_INSTRUCTIONS) {
              setInstructions(e.target.value);
            }
          }}
          helperText={`${instructions.length}/${MAX_INSTRUCTIONS}`}
          FormHelperTextProps={{
            sx: {
              textAlign: 'right',
              mr: 0.5,
              mt: 0.75,
              color: isDarkMode ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.45)',
            },
          }}
          sx={{
            '& .MuiOutlinedInput-root': {
              borderRadius: 2,
              color: textColor,
              alignItems: 'flex-start',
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
          onClick={handleSave}
          disabled={!canSave}
          variant="contained"
          disableElevation
          sx={{
            textTransform: 'none',
            borderRadius: 2,
            px: 2.5,
            bgcolor: canSave
              ? isDarkMode
                ? 'rgba(255,255,255,0.85)'
                : 'rgba(0,0,0,0.85)'
              : isDarkMode
                ? 'rgba(255,255,255,0.18)'
                : 'rgba(0,0,0,0.12)',
            color: canSave
              ? isDarkMode
                ? '#1a1a1a'
                : '#fff'
              : isDarkMode
                ? 'rgba(255,255,255,0.35)'
                : 'rgba(0,0,0,0.35)',
            '&:hover': {
              bgcolor: canSave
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
          Сохранить
        </Button>
      </DialogActions>
    </Dialog>
  );
}
