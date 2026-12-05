import React, { useMemo } from 'react';
import { Box, List, ListItemButton, ListItemText, Paper, Typography } from '@mui/material';
import { filterSlashCommands, type SlashCommand } from '../../coding/slashCommands';

type CodingSlashMenuProps = {
  value: string;
  onPick: (cmd: SlashCommand) => void;
};

export default function CodingSlashMenu({ value, onPick }: CodingSlashMenuProps) {
  const items = useMemo(() => filterSlashCommands(value), [value]);
  if (!items.length) return null;

  return (
    <Paper
      elevation={4}
      sx={{
        mb: 0.75,
        maxWidth: 420,
        overflow: 'hidden',
        border: '1px solid',
        borderColor: 'divider',
      }}
    >
      <Box sx={{ px: 1, py: 0.5 }}>
        <Typography variant="caption" color="text.secondary">
          Coding commands
        </Typography>
      </Box>
      <List dense disablePadding>
        {items.map((cmd) => (
          <ListItemButton key={cmd.id} onClick={() => onPick(cmd)} sx={{ py: 0.5 }}>
            <ListItemText
              primary={cmd.label}
              secondary={cmd.description}
              primaryTypographyProps={{
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                fontSize: 13,
                fontWeight: 600,
              }}
              secondaryTypographyProps={{ fontSize: 11 }}
            />
          </ListItemButton>
        ))}
      </List>
    </Paper>
  );
}
