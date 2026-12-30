import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTheme } from '@mui/material/styles';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  IconButton,
  Popover,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { Cloud as CloudIcon } from '@mui/icons-material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import HelpOutlineIcon from '@mui/icons-material/HelpOutline';
import { authFetch, getApiUrl } from '../../config/api';
import { useAuth } from '../../contexts/AuthContext';
import {
  getDropdownChevronSx,
  getDropdownItemStateSx,
  getDropdownItemSx,
  getDropdownPopoverPaperSx,
  getDropdownTriggerButtonSx,
  getDropdownTriggerTextSx,
  getFormFieldInputSx,
} from '../../constants/menuStyles';
import {
  MODEL_SETTINGS_CARD_SX,
  MODEL_SETTINGS_HELP_ICON_BUTTON_SX,
  MODEL_SETTINGS_LABEL_WRAPPER_SX,
  MODEL_SETTINGS_SECTION_TITLE_SX,
} from '../../constants/modelSettingsStyles';

type AltUrl = { id: string; label: string; base_url: string };

type CloudProvider = {
  id: string;
  title: string;
  kind: string;
  base_url: string;
  hint: string;
  alt_base_urls: AltUrl[];
  custom: boolean;
  enabled: boolean;
  models: string[];
  api_key_set: boolean;
  api_key_preview: string | null;
  api_key_source: 'env' | 'ui' | null;
};

type CloudState = {
  can_edit: boolean;
  presets: CloudProvider[];
  custom: CloudProvider[];
};

type Choice = { id: string; label: string };

const CUSTOM_ID = '__custom__';

const KIND_OPTIONS: Choice[] = [
  { id: 'openai-compat', label: 'OpenAI-совместимый' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'openrouter', label: 'OpenRouter' },
];

function parseModels(value: string): string[] {
  return value
    .split(/[,;\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

async function readDetail(response: Response, fallback: string): Promise<string> {
  try {
    const body = await response.json();
    if (typeof body?.detail === 'string' && body.detail.trim()) return body.detail;
  } catch {
    /* ответ без JSON */
  }
  return fallback;
}

function HelpLabel({
  text,
  help,
  ariaLabel,
}: {
  text: string;
  help: string;
  ariaLabel: string;
}) {
  return (
    <Box sx={MODEL_SETTINGS_LABEL_WRAPPER_SX} component="span">
      {text}
      <Tooltip title={help} arrow>
        <IconButton
          size="small"
          sx={MODEL_SETTINGS_HELP_ICON_BUTTON_SX}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          aria-label={ariaLabel}
        >
          <HelpOutlineIcon fontSize="small" color="action" />
        </IconButton>
      </Tooltip>
    </Box>
  );
}

function SettingsDropdown({
  label,
  value,
  options,
  open,
  anchorEl,
  isDarkMode,
  onOpen,
  onClose,
  onChange,
}: {
  label: string;
  value: string;
  options: Choice[];
  open: boolean;
  anchorEl: HTMLElement | null;
  isDarkMode: boolean;
  onOpen: (el: HTMLElement) => void;
  onClose: () => void;
  onChange: (id: string) => void;
}) {
  const selected = options.find((item) => item.id === value)?.label || value;
  return (
    <Box>
      <Typography variant="body2" sx={{ mb: 0.75, fontWeight: 500 }}>
        {label}
      </Typography>
      <Box
        role="button"
        tabIndex={0}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={(event) => onOpen(event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onOpen(event.currentTarget);
          }
        }}
        sx={getDropdownTriggerButtonSx(isDarkMode)}
      >
        <Typography sx={getDropdownTriggerTextSx(isDarkMode)}>{selected}</Typography>
        <ExpandMoreIcon
          sx={{
            ...getDropdownChevronSx(isDarkMode),
            transform: open ? 'rotate(180deg)' : 'none',
          }}
        />
      </Box>
      <Popover
        open={open}
        anchorEl={anchorEl}
        onClose={onClose}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        slotProps={{ paper: { sx: getDropdownPopoverPaperSx(anchorEl, isDarkMode) } }}
      >
        <Box sx={{ py: 0.5, maxHeight: 280, overflowY: 'auto', minWidth: anchorEl?.clientWidth || 220 }}>
          {options.map((item) => (
            <Box
              key={item.id}
              role="option"
              aria-selected={item.id === value}
              onClick={() => {
                onChange(item.id);
                onClose();
              }}
              sx={{
                ...getDropdownItemSx(isDarkMode),
                ...getDropdownItemStateSx(isDarkMode, item.id === value),
              }}
            >
              {item.label}
            </Box>
          ))}
        </Box>
      </Popover>
    </Box>
  );
}

export default function CloudModelsSettings({
  isDarkMode: isDarkModeProp,
}: {
  isDarkMode?: boolean;
} = {}) {
  const theme = useTheme();
  const isDarkMode = isDarkModeProp ?? theme.palette.mode === 'dark';
  const fieldSx = useMemo(() => getFormFieldInputSx(isDarkMode), [isDarkMode]);
  const { user } = useAuth();
  const isAdmin = Boolean(user?.is_admin);
  const [state, setState] = useState<CloudState | null>(null);
  const [providerChoice, setProviderChoice] = useState('openai');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('https://api.openai.com');
  const [models, setModels] = useState('');
  const [customId, setCustomId] = useState('');
  const [customTitle, setCustomTitle] = useState('');
  const [customKind, setCustomKind] = useState('openai-compat');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [providerAnchor, setProviderAnchor] = useState<HTMLElement | null>(null);
  const [regionAnchor, setRegionAnchor] = useState<HTMLElement | null>(null);
  const [kindAnchor, setKindAnchor] = useState<HTMLElement | null>(null);

  const presets = state?.presets || [];
  const customProviders = state?.custom || [];
  const connected = useMemo(
    () => [...presets, ...customProviders].filter((item) => item.api_key_set),
    [presets, customProviders],
  );
  const selectedPreset = presets.find((item) => item.id === providerChoice) || null;
  const isCustom = providerChoice === CUSTOM_ID;
  const alreadyConnected = Boolean(
    (isCustom ? customProviders : presets).find((item) => item.id === (isCustom ? customId.trim().toLowerCase() : providerChoice))
      ?.api_key_set,
  );
  const providerOptions = useMemo(
    () => [...presets.map((item) => ({ id: item.id, label: item.title })), { id: CUSTOM_ID, label: 'Другой API' }],
    [presets],
  );
  const regionOptions = (selectedPreset?.alt_base_urls || []).map((item) => ({
    id: item.base_url,
    label: item.label,
  }));
  const regionValue =
    selectedPreset?.alt_base_urls?.some((item) => item.base_url === baseUrl)
      ? baseUrl
      : selectedPreset?.alt_base_urls?.[0]?.base_url || '';

  const applyPreset = useCallback((preset: CloudProvider | undefined) => {
    if (!preset) return;
    setBaseUrl(preset.base_url || '');
    setModels((preset.models || []).join(', '));
  }, []);

  const load = useCallback(async () => {
    const response = await authFetch(getApiUrl('/api/llm-providers/cloud'));
    if (!response.ok) {
      setError(await readDetail(response, 'Не удалось загрузить облачные модели'));
      return;
    }
    const next = (await response.json()) as CloudState;
    setState(next);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!state) return;
    const preset = state.presets.find((item) => item.id === providerChoice);
    if (preset && !baseUrl) applyPreset(preset);
  }, [state, providerChoice, baseUrl, applyPreset]);

  const onProviderChange = (value: string) => {
    setProviderChoice(value);
    setApiKey('');
    setModels('');
    if (value === CUSTOM_ID) {
      setBaseUrl('');
      return;
    }
    applyPreset(presets.find((item) => item.id === value));
  };

  const saveConnection = async () => {
    const id = isCustom ? customId.trim().toLowerCase() : providerChoice;
    if (isCustom && !id) {
      setError('Укажите идентификатор своего API');
      return;
    }
    if (isCustom && !baseUrl.trim()) {
      setError('Укажите адрес своего API');
      return;
    }
    if (!apiKey.trim() && !alreadyConnected) {
      setError('Вставьте API-ключ');
      return;
    }
    setBusy(true);
    setError('');
    setInfo('');
    try {
      const response = await authFetch(getApiUrl(`/api/llm-providers/cloud/${encodeURIComponent(id)}`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: apiKey.trim() || null,
          base_url: baseUrl.trim() || null,
          title: isCustom ? customTitle.trim() || id : selectedPreset?.title,
          kind: isCustom ? customKind : selectedPreset?.kind,
          models: parseModels(models),
          enabled: true,
        }),
      });
      if (!response.ok) {
        setError(await readDetail(response, 'Не удалось сохранить API-ключ'));
        return;
      }
      setApiKey('');
      setInfo('Подключение сохранено. Модели появятся в списке моделей чата.');
      await load();
    } finally {
      setBusy(false);
    }
  };

  const checkProvider = async (id: string) => {
    setBusy(true);
    setError('');
    setInfo('');
    try {
      const response = await authFetch(getApiUrl(`/api/llm-providers/cloud/${encodeURIComponent(id)}/check`), {
        method: 'POST',
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(typeof body?.detail === 'string' ? body.detail : 'Не удалось проверить ключ');
        return;
      }
      if (!body.ok) {
        setError(body.detail || 'Список моделей пуст');
        return;
      }
      setInfo(`Ключ принят. Доступно моделей: ${body.model_count}.`);
    } finally {
      setBusy(false);
    }
  };

  const deleteProvider = async (id: string) => {
    setBusy(true);
    setError('');
    setInfo('');
    try {
      const response = await authFetch(getApiUrl(`/api/llm-providers/cloud/${encodeURIComponent(id)}`), {
        method: 'DELETE',
      });
      if (!response.ok) {
        setError(await readDetail(response, 'Не удалось удалить ключ'));
        return;
      }
      setInfo('Подключение удалено');
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card sx={MODEL_SETTINGS_CARD_SX}>
      <CardContent>
        <Typography variant="h6" gutterBottom sx={MODEL_SETTINGS_SECTION_TITLE_SX}>
          <CloudIcon color="primary" />
          Модели по API
          <Tooltip
            title="Локальные модели остаются доступны. Выберите сервис, вставьте ключ и нажмите «Добавить». Так можно подключить GPT, Claude, Kimi, DeepSeek, Qwen и другие API."
            arrow
          >
            <IconButton
              size="small"
              sx={{
                ml: 0.5,
                opacity: 0.7,
                '&:hover': { opacity: 1, '& .MuiSvgIcon-root': { color: 'primary.main' } },
              }}
              aria-label="Справка: модели по API"
            >
              <HelpOutlineIcon fontSize="small" color="action" />
            </IconButton>
          </Tooltip>
        </Typography>
        {!isAdmin && (
          <Alert severity="info" sx={{ mb: 2 }}>
            API-ключи облачных моделей может добавить администратор.
          </Alert>
        )}
        {error && (
          <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError('')}>
            {error}
          </Alert>
        )}
        {info && (
          <Alert severity="success" sx={{ mb: 2 }} onClose={() => setInfo('')}>
            {info}
          </Alert>
        )}

        <Stack spacing={1} sx={{ mb: 2 }}>
          {state && connected.length === 0 && (
            <Typography variant="body2" color="text.secondary">
              Пока нет подключённых API.
            </Typography>
          )}
          {connected.map((provider) => (
            <Box
              key={provider.id}
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                flexWrap: 'wrap',
                border: '1px solid',
                borderColor: 'divider',
                borderRadius: 1,
                px: 1.5,
                py: 1,
              }}
            >
              <Typography variant="subtitle2" sx={{ mr: 'auto' }}>
                {provider.title}
              </Typography>
              <Chip size="small" color="success" label={provider.api_key_preview || 'ключ задан'} />
              {provider.api_key_source === 'env' && <Chip size="small" label="из переменной окружения" />}
              {isAdmin && (
                <>
                  <Button size="small" disabled={busy} onClick={() => void checkProvider(provider.id)}>
                    Проверить
                  </Button>
                  <Button size="small" color="error" disabled={busy} onClick={() => void deleteProvider(provider.id)}>
                    Удалить
                  </Button>
                </>
              )}
            </Box>
          ))}
        </Stack>

        {isAdmin && state && (
          <Stack spacing={1.5}>
            <SettingsDropdown
              label="Сервис"
              value={presets.some((item) => item.id === providerChoice) || providerChoice === CUSTOM_ID ? providerChoice : presets[0]?.id || CUSTOM_ID}
              options={providerOptions}
              open={Boolean(providerAnchor)}
              anchorEl={providerAnchor}
              isDarkMode={isDarkMode}
              onOpen={setProviderAnchor}
              onClose={() => setProviderAnchor(null)}
              onChange={onProviderChange}
            />

            {isCustom && (
              <>
                <TextField
                  size="small"
                  label={
                    <HelpLabel
                      text="Идентификатор"
                      help="Латиница, например my-gateway"
                      ariaLabel="Справка: идентификатор"
                    />
                  }
                  value={customId}
                  onChange={(event) => setCustomId(event.target.value)}
                  InputLabelProps={{ shrink: true }}
                  sx={fieldSx}
                  fullWidth
                />
                <TextField
                  size="small"
                  label="Название"
                  value={customTitle}
                  onChange={(event) => setCustomTitle(event.target.value)}
                  InputLabelProps={{ shrink: true }}
                  sx={fieldSx}
                  fullWidth
                />
                <SettingsDropdown
                  label="Тип API"
                  value={customKind}
                  options={KIND_OPTIONS}
                  open={Boolean(kindAnchor)}
                  anchorEl={kindAnchor}
                  isDarkMode={isDarkMode}
                  onOpen={setKindAnchor}
                  onClose={() => setKindAnchor(null)}
                  onChange={setCustomKind}
                />
              </>
            )}

            {selectedPreset && selectedPreset.alt_base_urls?.length > 0 && (
              <SettingsDropdown
                label="Регион API"
                value={regionValue}
                options={regionOptions}
                open={Boolean(regionAnchor)}
                anchorEl={regionAnchor}
                isDarkMode={isDarkMode}
                onOpen={setRegionAnchor}
                onClose={() => setRegionAnchor(null)}
                onChange={setBaseUrl}
              />
            )}

            {(isCustom || !selectedPreset?.alt_base_urls?.length) && (
              <TextField
                size="small"
                label={
                  <HelpLabel
                    text="Адрес API"
                    help="Без /v1 в конце — этот путь добавляется автоматически"
                    ariaLabel="Справка: адрес API"
                  />
                }
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
                InputLabelProps={{ shrink: true }}
                sx={fieldSx}
                fullWidth
              />
            )}

            <TextField
              size="small"
              label="API-ключ"
              type="password"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={alreadyConnected ? 'Оставьте пустым, чтобы не менять ключ' : 'Вставьте ключ'}
              InputLabelProps={{ shrink: true }}
              sx={fieldSx}
              fullWidth
              autoComplete="off"
            />
            <TextField
              size="small"
              label={
                <HelpLabel
                  text="Модели"
                  help="Необязательно. Если список API недоступен, укажите id через запятую"
                  ariaLabel="Справка: модели"
                />
              }
              value={models}
              onChange={(event) => setModels(event.target.value)}
              InputLabelProps={{ shrink: true }}
              sx={fieldSx}
              fullWidth
            />
            <Box>
              <Button variant="contained" disabled={busy} onClick={() => void saveConnection()}>
                {alreadyConnected ? 'Сохранить' : 'Добавить'}
              </Button>
            </Box>
          </Stack>
        )}
      </CardContent>
    </Card>
  );
}
