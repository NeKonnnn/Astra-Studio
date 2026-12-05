import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  Box,
  Button,
  IconButton,
  Typography,
  LinearProgress,
  Alert,
  Tooltip,
  Collapse,
  TextField,
  InputAdornment,
  useTheme,
} from '@mui/material';
import {
  Close as CloseIcon,
  Add as AddIcon,
  DeleteOutline as DeleteIcon,
  FileDownloadOutlined as DownloadIcon,
  Description as FileIcon,
  PictureAsPdf as PdfIcon,
  TableChart as ExcelIcon,
  TextSnippet as TxtIcon,
  Article as DocxIcon,
  Image as ImageIcon,
  ExpandMore as ExpandMoreIcon,
  Search as SearchIcon,
  Clear as ClearIcon,
  AutoStories as KbIcon,
  OpenInNew as OpenInNewIcon,
} from '@mui/icons-material';
import { authFetch, getApiUrl, API_ENDPOINTS, getAuthFetchHeaders } from '../config/api';
import { ASTRA_OPEN_KNOWLEDGE_BASES_SIDEBAR } from '../constants/hotkeys';
import { formatRagApiDetail } from '../utils/ragPendingUpload';

/** Палитра как в KnowledgeBasesSidebarPanel (создание/редактирование БЗ). */
function getFileIconBg(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  if (ext === 'pdf') return '#e53935';
  if (['docx', 'doc'].includes(ext)) return '#1976d2';
  if (['xlsx', 'xls', 'csv'].includes(ext)) return '#43a047';
  if (ext === 'txt') return '#607d8b';
  if (['jpg', 'jpeg', 'png', 'webp', 'bmp'].includes(ext)) return '#8e24aa';
  return '#5c6bc0';
}

const fileIconSx = { fontSize: 18, color: 'white' };

function getFileIcon(filename: string) {
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  if (ext === 'pdf') return <PdfIcon sx={fileIconSx} />;
  if (['xlsx', 'xls', 'csv'].includes(ext)) return <ExcelIcon sx={fileIconSx} />;
  if (ext === 'txt') return <TxtIcon sx={fileIconSx} />;
  if (['docx', 'doc'].includes(ext)) return <DocxIcon sx={fileIconSx} />;
  if (['jpg', 'jpeg', 'png', 'webp', 'bmp'].includes(ext)) return <ImageIcon sx={fileIconSx} />;
  return <FileIcon sx={fileIconSx} />;
}

function formatFileSizeCompact(bytes: number | null | undefined): string {
  if (bytes == null || !bytes) return '—';
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}M`;
}

export interface ProjectKbDoc {
  id: number;
  filename: string;
  size?: number | null;
  knowledgeBaseId: number;
}

interface KbMeta {
  id: number;
  name: string;
  description?: string;
}

interface SearchHit {
  kind: 'kb' | 'file';
  kbId: number;
  kbName: string;
  docId?: number;
  filename?: string;
  pathLabel: string;
}

export interface ProjectFilesModalProps {
  open: boolean;
  onClose: () => void;
  knowledgeBaseIds: number[];
  knowledgeBasesEnabled?: boolean;
}

export default function ProjectFilesModal({
  open,
  onClose,
  knowledgeBaseIds,
  knowledgeBasesEnabled = true,
}: ProjectFilesModalProps) {
  const theme = useTheme();
  const isDarkMode = theme.palette.mode === 'dark';
  const fileChipRefs = useRef<Record<number, HTMLDivElement | null>>({});

  const [knowledgeBases, setKnowledgeBases] = useState<KbMeta[]>([]);
  const [documents, setDocuments] = useState<ProjectKbDoc[]>([]);
  const [loading, setLoading] = useState(false);
  const [expandedKbIds, setExpandedKbIds] = useState<Set<number>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightedDocId, setHighlightedDocId] = useState<number | null>(null);
  const [banner, setBanner] = useState<{
    message: string;
    severity: 'success' | 'error' | 'info' | 'warning';
  } | null>(null);

  const textColor = isDarkMode ? 'white' : '#333';
  const mutedColor = isDarkMode ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.5)';
  const chipBorder = isDarkMode ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.15)';
  const rowHover = isDarkMode ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)';
  const suggestBg = isDarkMode ? '#333' : '#f7f7f7';

  const attachedIdsKey = knowledgeBasesEnabled
    ? knowledgeBaseIds.map(Number).filter((id) => Number.isFinite(id) && id > 0).join(',')
    : '';
  const attachedIds = useMemo(
    () =>
      attachedIdsKey
        ? attachedIdsKey.split(',').map(Number).filter((id) => Number.isFinite(id) && id > 0)
        : [],
    [attachedIdsKey],
  );

  const kbNameById = useMemo(() => {
    const map = new Map<number, string>();
    for (const kb of knowledgeBases) map.set(kb.id, kb.name);
    return map;
  }, [knowledgeBases]);

  const docsByKbId = useMemo(() => {
    const map = new Map<number, ProjectKbDoc[]>();
    for (const id of attachedIds) map.set(id, []);
    for (const doc of documents) {
      const list = map.get(doc.knowledgeBaseId);
      if (list) list.push(doc);
      else map.set(doc.knowledgeBaseId, [doc]);
    }
    return map;
  }, [documents, attachedIds]);

  const fetchData = useCallback(async () => {
    if (!attachedIds.length) {
      setKnowledgeBases([]);
      setDocuments([]);
      return;
    }
    setLoading(true);
    setBanner(null);
    try {
      const idSet = new Set(attachedIds);
      const headers = getAuthFetchHeaders();

      const [kbResp, docsResp] = await Promise.all([
        authFetch(`${getApiUrl(API_ENDPOINTS.KNOWLEDGE_BASES)}/list?limit=100`, { headers }),
        authFetch(getApiUrl(API_ENDPOINTS.KB_DOCUMENTS_LIST), { headers }),
      ]);

      let kbMetas: KbMeta[] = [];
      if (kbResp.ok) {
        const kbData = await kbResp.json();
        const items: unknown[] = Array.isArray(kbData) ? kbData : kbData.items || [];
        kbMetas = items
          .map((row) => {
            const r = row as Record<string, unknown>;
            const id = Number(r.id);
            if (!Number.isFinite(id) || !idSet.has(id)) return null;
            return {
              id,
              name: String(r.name || `База #${id}`),
              description: typeof r.description === 'string' ? r.description : undefined,
            } as KbMeta;
          })
          .filter((x): x is KbMeta => x != null);
      }
      // Сохраняем порядок прикрепления + fallback, если БЗ нет в list
      const byId = new Map(kbMetas.map((k) => [k.id, k]));
      const ordered = attachedIds.map(
        (id) => byId.get(id) || { id, name: `База #${id}` },
      );
      setKnowledgeBases(ordered);

      if (!docsResp.ok) throw new Error(`HTTP ${docsResp.status}`);
      const data = await docsResp.json();
      const rows: unknown[] = Array.isArray(data) ? data : data.documents || [];
      const docs: ProjectKbDoc[] = [];
      for (const row of rows) {
        const r = row as Record<string, unknown>;
        const meta = (r.metadata && typeof r.metadata === 'object'
          ? (r.metadata as Record<string, unknown>)
          : {}) as Record<string, unknown>;
        const kbId = Number(meta.knowledge_base_id ?? r.knowledge_base_id);
        if (!Number.isFinite(kbId) || !idSet.has(kbId)) continue;
        const id = Number(r.id);
        if (!Number.isFinite(id)) continue;
        docs.push({
          id,
          filename: String(r.filename || ''),
          size: (r.size as number | null) ?? null,
          knowledgeBaseId: kbId,
        });
      }
      setDocuments(docs);
    } catch (e) {
      setDocuments([]);
      setBanner({
        message: `Не удалось загрузить данные: ${e instanceof Error ? e.message : String(e)}`,
        severity: 'error',
      });
    } finally {
      setLoading(false);
    }
  }, [attachedIds]);

  useEffect(() => {
    if (!open) return;
    setSearchQuery('');
    setHighlightedDocId(null);
    setExpandedKbIds(new Set());
    void fetchData();
  }, [open, fetchData]);

  const searchHits = useMemo((): SearchHit[] => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const hits: SearchHit[] = [];

    for (const kb of knowledgeBases) {
      if (kb.name.toLowerCase().includes(q)) {
        hits.push({
          kind: 'kb',
          kbId: kb.id,
          kbName: kb.name,
          pathLabel: kb.name,
        });
      }
    }

    for (const doc of documents) {
      if (!doc.filename.toLowerCase().includes(q)) continue;
      const kbName = kbNameById.get(doc.knowledgeBaseId) || `База #${doc.knowledgeBaseId}`;
      hits.push({
        kind: 'file',
        kbId: doc.knowledgeBaseId,
        kbName,
        docId: doc.id,
        filename: doc.filename,
        pathLabel: `${kbName} / ${doc.filename}`,
      });
    }

    return hits.slice(0, 12);
  }, [searchQuery, knowledgeBases, documents, kbNameById]);

  const filteredKnowledgeBases = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return knowledgeBases;
    // При активном поиске в основном списке показываем БЗ, попавшие в hits (или содержащие файлы)
    const kbIds = new Set(searchHits.map((h) => h.kbId));
    return knowledgeBases.filter((kb) => kbIds.has(kb.id));
  }, [knowledgeBases, searchQuery, searchHits]);

  const toggleKb = (kbId: number) => {
    setExpandedKbIds((prev) => {
      const next = new Set(prev);
      if (next.has(kbId)) next.delete(kbId);
      else next.add(kbId);
      return next;
    });
  };

  const focusFileInKb = (kbId: number, docId?: number) => {
    setExpandedKbIds((prev) => new Set(prev).add(kbId));
    setHighlightedDocId(docId ?? null);
    setSearchQuery('');
    window.requestAnimationFrame(() => {
      if (docId == null) return;
      const el = fileChipRefs.current[docId];
      el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  };

  const handleAddFiles = () => {
    onClose();
    window.dispatchEvent(
      new CustomEvent(ASTRA_OPEN_KNOWLEDGE_BASES_SIDEBAR, { detail: { create: true } }),
    );
  };

  const handleOpenKbInSidebar = (kbId: number) => {
    onClose();
    window.dispatchEvent(
      new CustomEvent(ASTRA_OPEN_KNOWLEDGE_BASES_SIDEBAR, { detail: { kbId } }),
    );
  };

  const handleDelete = async (doc: ProjectKbDoc) => {
    try {
      const url = getApiUrl(`${API_ENDPOINTS.KB_DOCUMENTS_DELETE}/${doc.id}`);
      const resp = await authFetch(url, {
        method: 'DELETE',
        headers: getAuthFetchHeaders(),
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(formatRagApiDetail(err.detail, `HTTP ${resp.status}`));
      }
      setDocuments((prev) => prev.filter((d) => d.id !== doc.id));
      setBanner({ message: `«${doc.filename}» удалён`, severity: 'success' });
    } catch (e) {
      setBanner({
        message: `Ошибка удаления: ${e instanceof Error ? e.message : String(e)}`,
        severity: 'error',
      });
    }
  };

  const renderFileChip = (doc: ProjectKbDoc) => {
    const highlighted = highlightedDocId === doc.id;
    return (
      <Box
        key={doc.id}
        ref={(el: HTMLDivElement | null) => {
          fileChipRefs.current[doc.id] = el;
        }}
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1.5,
          px: 1.5,
          py: 1.25,
          borderRadius: 2,
          border: `1px solid ${highlighted ? (isDarkMode ? 'rgba(255,255,255,0.55)' : 'rgba(0,0,0,0.45)') : chipBorder}`,
          bgcolor: highlighted
            ? isDarkMode
              ? 'rgba(255,255,255,0.08)'
              : 'rgba(25, 118, 210, 0.08)'
            : 'transparent',
          transition: 'border-color 0.2s, background-color 0.2s',
        }}
      >
        <Box
          sx={{
            width: 36,
            height: 36,
            borderRadius: 1.5,
            bgcolor: getFileIconBg(doc.filename),
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          {getFileIcon(doc.filename)}
        </Box>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography noWrap sx={{ color: textColor, fontSize: '0.9rem', fontWeight: 500 }}>
            {doc.filename}
          </Typography>
          <Typography sx={{ color: mutedColor, fontSize: '0.75rem' }}>
            {formatFileSizeCompact(doc.size)}
          </Typography>
        </Box>
        <Tooltip title="Скачивание исходного файла пока недоступно">
          <span>
            <IconButton size="small" disabled aria-label="Скачать" sx={{ color: mutedColor }}>
              <DownloadIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title="Удалить">
          <IconButton
            size="small"
            aria-label={`Удалить ${doc.filename}`}
            onClick={() => handleDelete(doc)}
            sx={{ color: textColor }}
          >
            <DeleteIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Box>
    );
  };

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
          minHeight: 420,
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
          gap: 1,
        }}
      >
        <Typography variant="h6" fontWeight={600} sx={{ color: textColor, fontSize: '1.15rem' }}>
          Файлы
        </Typography>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <Button
            startIcon={<AddIcon sx={{ fontSize: 18 }} />}
            onClick={handleAddFiles}
            sx={{
              textTransform: 'none',
              color: textColor,
              fontWeight: 500,
              '&:hover': { backgroundColor: rowHover },
            }}
          >
            Добавить файлы
          </Button>
          <IconButton onClick={onClose} size="small" aria-label="Закрыть" sx={{ color: textColor }}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </Box>
      </DialogTitle>

      <DialogContent sx={{ px: 3, pt: 1, pb: 3 }}>
        {banner && (
          <Alert severity={banner.severity} onClose={() => setBanner(null)} sx={{ mb: 2 }}>
            {banner.message}
          </Alert>
        )}

        {attachedIds.length > 0 && (
          <Box sx={{ position: 'relative', mb: 2 }}>
            <TextField
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Поиск по базам и файлам…"
              size="small"
              fullWidth
              inputProps={{ 'aria-label': 'Поиск по базам знаний и файлам' }}
              InputProps={{
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon sx={{ fontSize: 20, color: mutedColor }} />
                  </InputAdornment>
                ),
                endAdornment: searchQuery ? (
                  <InputAdornment position="end">
                    <IconButton
                      size="small"
                      aria-label="Очистить поиск"
                      onClick={() => setSearchQuery('')}
                      edge="end"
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
                  '& fieldset': { borderColor: chipBorder },
                  '&:hover fieldset': {
                    borderColor: isDarkMode ? 'rgba(255,255,255,0.4)' : 'rgba(0,0,0,0.35)',
                  },
                },
              }}
            />

            {searchQuery.trim() && searchHits.length > 0 && (
              <Box
                sx={{
                  position: 'absolute',
                  zIndex: 5,
                  left: 0,
                  right: 0,
                  mt: 0.5,
                  maxHeight: 240,
                  overflowY: 'auto',
                  borderRadius: 2,
                  border: `1px solid ${chipBorder}`,
                  bgcolor: suggestBg,
                  boxShadow: 3,
                }}
              >
                {searchHits.map((hit) => (
                  <Box
                    key={`${hit.kind}-${hit.kbId}-${hit.docId ?? 'kb'}`}
                    onClick={() => focusFileInKb(hit.kbId, hit.docId)}
                    sx={{
                      px: 1.5,
                      py: 1,
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 0.25,
                      '&:hover': { bgcolor: rowHover },
                    }}
                  >
                    <Typography
                      sx={{
                        color: textColor,
                        fontSize: '0.85rem',
                        fontWeight: 500,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {hit.pathLabel}
                    </Typography>
                    <Typography sx={{ color: mutedColor, fontSize: '0.7rem' }}>
                      {hit.kind === 'file' ? 'Файл в базе знаний' : 'База знаний'}
                    </Typography>
                  </Box>
                ))}
              </Box>
            )}

            {searchQuery.trim() && searchHits.length === 0 && !loading && (
              <Typography sx={{ color: mutedColor, fontSize: '0.8rem', mt: 1 }}>
                Ничего не найдено по запросу «{searchQuery.trim()}»
              </Typography>
            )}
          </Box>
        )}

        {loading && <LinearProgress sx={{ mb: 2, borderRadius: 1 }} />}

        {!loading && knowledgeBases.length === 0 ? (
          <Typography sx={{ color: mutedColor, py: 4, textAlign: 'center' }}>
            К проекту пока не прикреплены базы знаний. Нажмите «Добавить файлы», чтобы создать БЗ и
            загрузить документы, затем прикрепите её к проекту.
          </Typography>
        ) : !loading && filteredKnowledgeBases.length === 0 ? (
          <Typography sx={{ color: mutedColor, py: 2, textAlign: 'center' }}>
            Нет совпадений в списке баз знаний.
          </Typography>
        ) : (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            {filteredKnowledgeBases.map((kb) => {
              const docs = docsByKbId.get(kb.id) || [];
              const expanded = expandedKbIds.has(kb.id);
              return (
                <Box
                  key={kb.id}
                  sx={{
                    borderRadius: 2,
                    border: `1px solid ${chipBorder}`,
                    overflow: 'hidden',
                  }}
                >
                  <Box
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 1,
                      px: 1.5,
                      py: 1.25,
                      cursor: 'pointer',
                      '&:hover': { bgcolor: rowHover },
                    }}
                    onClick={() => toggleKb(kb.id)}
                  >
                    <KbIcon sx={{ fontSize: 22, color: mutedColor, flexShrink: 0 }} />
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Typography
                        noWrap
                        sx={{ color: textColor, fontSize: '0.95rem', fontWeight: 600 }}
                      >
                        {kb.name}
                      </Typography>
                      <Typography sx={{ color: mutedColor, fontSize: '0.75rem' }}>
                        {docs.length === 0
                          ? 'Нет файлов'
                          : `${docs.length} ${docs.length === 1 ? 'файл' : docs.length < 5 ? 'файла' : 'файлов'}`}
                      </Typography>
                    </Box>
                    <Tooltip title="Открыть в панели баз знаний">
                      <IconButton
                        size="small"
                        aria-label={`Открыть ${kb.name} в панели БЗ`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenKbInSidebar(kb.id);
                        }}
                        sx={{ color: mutedColor }}
                      >
                        <OpenInNewIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                    <ExpandMoreIcon
                      sx={{
                        color: mutedColor,
                        transform: expanded ? 'rotate(180deg)' : 'rotate(0deg)',
                        transition: 'transform 0.2s',
                      }}
                    />
                  </Box>

                  <Collapse in={expanded}>
                    <Box
                      sx={{
                        px: 1.5,
                        pb: 1.5,
                        pt: 0.5,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 1,
                        borderTop: `1px solid ${chipBorder}`,
                      }}
                    >
                      {docs.length === 0 ? (
                        <Typography sx={{ color: mutedColor, fontSize: '0.8rem', py: 1 }}>
                          В этой базе знаний пока нет файлов.
                        </Typography>
                      ) : (
                        docs.map((doc) => renderFileChip(doc))
                      )}
                    </Box>
                  </Collapse>
                </Box>
              );
            })}
          </Box>
        )}
      </DialogContent>
    </Dialog>
  );
}
