import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Box,
  CircularProgress,
  IconButton,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  ExpandLess,
  ExpandMore,
  Folder as FolderIcon,
  FolderOpen as FolderOpenIcon,
  InsertDriveFile as FileIcon,
  NoteAdd as NoteAddIcon,
  CreateNewFolder as CreateNewFolderIcon,
  DataObject as JsonIcon,
  Code as CodeIcon,
  Html as HtmlIcon,
  Css as CssIcon,
  Javascript as JsIcon,
  Description as MdIcon,
  Image as ImageIcon,
  Settings as ConfigIcon,
  Terminal as ShellIcon,
  Refresh as RefreshIcon,
  DeleteOutline as DeleteIcon,
} from '@mui/icons-material';
import { deleteCodingFs, listCodingFs, writeCodingFs, type CodingFsEntry } from '../../coding/api';

type CodingFileTreeProps = {
  workspace: string;
  selectedPath: string | null;
  onSelectFile: (path: string) => void;
  refreshToken?: number;
  isDarkMode?: boolean;
  onFsMutated?: () => void;
  pendingPaths?: string[];
};

type DirState = {
  loading: boolean;
  error?: string;
  entries?: CodingFsEntry[];
};

function fileIcon(name: string): { Icon: typeof FileIcon; color: string } {
  const lower = name.toLowerCase();
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : '';
  switch (ext) {
    case 'py':
      return { Icon: CodeIcon, color: '#4B8BBE' };
    case 'ts':
    case 'tsx':
      return { Icon: CodeIcon, color: '#3178C6' };
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return { Icon: JsIcon, color: '#F7DF1E' };
    case 'json':
      return { Icon: JsonIcon, color: '#CBB41A' };
    case 'html':
    case 'htm':
      return { Icon: HtmlIcon, color: '#E34F26' };
    case 'css':
    case 'scss':
    case 'sass':
      return { Icon: CssIcon, color: '#264DE4' };
    case 'md':
    case 'mdx':
    case 'txt':
      return { Icon: MdIcon, color: '#42A5F5' };
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'gif':
    case 'webp':
    case 'svg':
      return { Icon: ImageIcon, color: '#AB47BC' };
    case 'yml':
    case 'yaml':
    case 'toml':
    case 'ini':
    case 'env':
      return { Icon: ConfigIcon, color: '#78909C' };
    case 'sh':
    case 'bash':
    case 'ps1':
    case 'bat':
    case 'cmd':
      return { Icon: ShellIcon, color: '#66BB6A' };
    default:
      return { Icon: FileIcon, color: '#90A4AE' };
  }
}

function joinPath(dir: string, name: string): string {
  const cleanDir = String(dir || '.').replace(/\\/g, '/').replace(/\/+$/, '');
  const cleanName = String(name || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!cleanName) return cleanDir === '.' ? '' : cleanDir;
  if (!cleanDir || cleanDir === '.') return cleanName;
  return `${cleanDir}/${cleanName}`;
}

function parentDirOf(path: string | null): string {
  if (!path) return '.';
  const norm = path.replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/');
  if (idx <= 0) return '.';
  return norm.slice(0, idx) || '.';
}

export default function CodingFileTree({
  workspace,
  selectedPath,
  onSelectFile,
  refreshToken = 0,
  isDarkMode = false,
  onFsMutated,
  pendingPaths = [],
}: CodingFileTreeProps) {
  const muted = isDarkMode ? 'rgba(255,255,255,0.55)' : 'rgba(0,0,0,0.5)';
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ '.': true });
  const [dirs, setDirs] = useState<Record<string, DirState>>({});
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const pendingSet = useMemo(() => new Set(pendingPaths), [pendingPaths]);

  const loadDir = useCallback(
    async (dirPath: string) => {
      setDirs((prev) => ({ ...prev, [dirPath]: { ...(prev[dirPath] || {}), loading: true, error: undefined } }));
      try {
        const res = await listCodingFs(workspace, dirPath);
        if (!res.ok) {
          setDirs((prev) => ({
            ...prev,
            [dirPath]: { loading: false, error: res.error || 'Ошибка списка', entries: [] },
          }));
          return;
        }
        setDirs((prev) => ({
          ...prev,
          [dirPath]: { loading: false, entries: res.entries || [] },
        }));
      } catch (e: any) {
        setDirs((prev) => ({
          ...prev,
          [dirPath]: { loading: false, error: e?.message || String(e), entries: [] },
        }));
      }
    },
    [workspace],
  );

  useEffect(() => {
    setDirs({});
    setExpanded({ '.': true });
    void loadDir('.');
  }, [workspace, loadDir]);

  // Soft refresh: перечитать уже открытые папки, не сбрасывая дерево.
  useEffect(() => {
    if (!refreshToken) return;
    const openDirs = Object.keys(expanded).filter((p) => expanded[p]);
    const targets = openDirs.length ? openDirs : ['.'];
    for (const dir of targets) {
      void loadDir(dir);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- только refreshToken триггерит soft-reload
  }, [refreshToken]);

  // Cursor-like: раскрыть родителей выбранного / pending файла и подгрузить их.
  useEffect(() => {
    const focusPaths = [selectedPath, ...pendingPaths].filter(Boolean) as string[];
    if (!focusPaths.length) return;
    const parents = new Set<string>(['.']);
    for (const filePath of focusPaths) {
      const parts = filePath.replace(/\\/g, '/').split('/').filter(Boolean);
      let acc = '';
      for (let i = 0; i < parts.length - 1; i += 1) {
        acc = acc ? `${acc}/${parts[i]}` : parts[i];
        parents.add(acc);
      }
    }
    setExpanded((prev) => {
      const next: Record<string, boolean> = { ...prev, '.': true };
      parents.forEach((p) => {
        next[p] = true;
      });
      return next;
    });
    parents.forEach((p) => {
      void loadDir(p);
    });
  }, [selectedPath, pendingPaths, refreshToken, loadDir]);

  const toggleDir = (path: string) => {
    setExpanded((prev) => {
      const nextOpen = !prev[path];
      if (nextOpen && !dirs[path]?.entries && !dirs[path]?.loading) {
        void loadDir(path);
      }
      return { ...prev, [path]: nextOpen };
    });
  };

  const createTargetDir = (): string => {
    if (!selectedPath) return '.';
    const parent = parentDirOf(selectedPath);
    const siblings = dirs[parent]?.entries || [];
    const self = siblings.find((x) => x.path === selectedPath);
    if (self?.type === 'dir') return selectedPath;
    return parent;
  };

  const handleCreateFile = async () => {
    const dir = createTargetDir();
    const name = window.prompt(
      dir === '.'
        ? 'Имя нового файла (например main.py):'
        : `Имя нового файла в «${dir}» (например utils.py):`,
      'untitled.py',
    );
    if (!name || !name.trim()) return;
    const path = joinPath(dir, name.trim());
    if (!path || path.includes('..')) {
      window.alert('Некорректный путь');
      return;
    }
    setBusyPath(path);
    try {
      const res = await writeCodingFs(workspace, path, '');
      if (!res.ok) {
        window.alert(res.error || 'Не удалось создать файл');
        return;
      }
      onFsMutated?.();
      await loadDir(dir);
      if (dir !== '.') await loadDir('.');
      setExpanded((prev) => ({ ...prev, [dir]: true }));
      onSelectFile(path);
    } catch (err: any) {
      window.alert(err?.message || String(err));
    } finally {
      setBusyPath(null);
    }
  };

  const handleCreateFolder = async () => {
    const dir = createTargetDir();
    const name = window.prompt(
      dir === '.' ? 'Имя новой папки:' : `Имя новой папки в «${dir}»:`,
      'new_folder',
    );
    if (!name || !name.trim()) return;
    const folderPath = joinPath(dir, name.trim());
    if (!folderPath || folderPath.includes('..')) {
      window.alert('Некорректный путь');
      return;
    }
    // FS write создаёт parents; маркер .gitkeep держит пустую папку.
    const marker = `${folderPath}/.gitkeep`;
    setBusyPath(folderPath);
    try {
      const res = await writeCodingFs(workspace, marker, '');
      if (!res.ok) {
        window.alert(res.error || 'Не удалось создать папку');
        return;
      }
      onFsMutated?.();
      await loadDir(dir);
      if (dir !== '.') await loadDir('.');
      setExpanded((prev) => ({ ...prev, [dir]: true, [folderPath]: true }));
      await loadDir(folderPath);
    } catch (err: any) {
      window.alert(err?.message || String(err));
    } finally {
      setBusyPath(null);
    }
  };

  const handleDelete = async (entry: CodingFsEntry, e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (entry.type === 'dir') {
      window.alert('Удаление папок из UI пока отключено. Удаляйте файлы по одному.');
      return;
    }
    if (!window.confirm(`Удалить файл «${entry.name}» из workspace?`)) return;
    setBusyPath(entry.path);
    try {
      const res = await deleteCodingFs(workspace, entry.path);
      if (!res.ok) {
        window.alert(res.error || 'Не удалось удалить');
        return;
      }
      onFsMutated?.();
      // обновить родительскую папку
      const parent =
        entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) || '.' : '.';
      await loadDir(parent === '' ? '.' : parent);
      if (parent !== '.') await loadDir('.');
    } catch (err: any) {
      window.alert(err?.message || String(err));
    } finally {
      setBusyPath(null);
    }
  };

  const renderEntries = (dirPath: string, depth: number): React.ReactNode => {
    const state = dirs[dirPath];
    if (!state) return null;
    if (state.loading) {
      return (
        <Box sx={{ pl: 2 + depth * 1.5, py: 0.5, display: 'flex', alignItems: 'center', gap: 1 }}>
          <CircularProgress size={12} />
          <Typography variant="caption" sx={{ color: muted }}>
            загрузка…
          </Typography>
        </Box>
      );
    }
    if (state.error) {
      return (
        <Typography variant="caption" sx={{ color: 'error.main', pl: 2 + depth * 1.5 }}>
          {state.error}
        </Typography>
      );
    }
    const diskEntries = (state.entries || []).filter((entry) => entry.name !== '.gitkeep');
    const known = new Set(diskEntries.map((e) => e.path));
    // Виртуальные pending/live файлы, которых ещё нет в listing (review или до refresh).
    const virtual: CodingFsEntry[] = [];
    pendingSet.forEach((p) => {
      const norm = p.replace(/\\/g, '/');
      const parent =
        norm.includes('/') ? norm.slice(0, norm.lastIndexOf('/')) || '.' : '.';
      if (parent !== dirPath) return;
      if (known.has(norm)) return;
      const name = norm.split('/').pop() || norm;
      if (!name || name === '.gitkeep') return;
      virtual.push({
        name,
        path: norm,
        type: 'file',
        size: null,
      } as CodingFsEntry);
    });
    const merged = [...diskEntries, ...virtual].sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return merged.map((entry) => {
      const isDir = entry.type === 'dir';
      const isOpen = Boolean(expanded[entry.path]);
      const selected = !isDir && selectedPath === entry.path;
      const isPending = pendingSet.has(entry.path);
      const { Icon, color } = isDir
        ? { Icon: isOpen ? FolderOpenIcon : FolderIcon, color: '#FFB74D' }
        : fileIcon(entry.name);
      const deleting = busyPath === entry.path;
      return (
        <React.Fragment key={entry.path}>
          <ListItemButton
            dense
            selected={selected}
            onClick={() => {
              if (isDir) toggleDir(entry.path);
              else onSelectFile(entry.path);
            }}
            sx={{
              py: 0.15,
              pl: 1 + depth * 1.5,
              pr: 0.5,
              borderRadius: 0.75,
              minHeight: 28,
              borderLeft: isPending ? '2px solid' : '2px solid transparent',
              borderColor: isPending ? 'warning.main' : 'transparent',
              '& .coding-tree-delete': { opacity: 0 },
              '&:hover .coding-tree-delete': { opacity: 1 },
            }}
          >
            <ListItemIcon sx={{ minWidth: 28, color }}>
              <Icon sx={{ fontSize: isDir ? 16 : 15 }} />
            </ListItemIcon>
            <ListItemText
              primary={entry.name}
              primaryTypographyProps={{
                fontSize: 12.5,
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                noWrap: true,
              }}
            />
            {!isDir ? (
              <Tooltip title="Удалить файл">
                <IconButton
                  className="coding-tree-delete"
                  size="small"
                  disabled={deleting}
                  onClick={(ev) => void handleDelete(entry, ev)}
                  aria-label={`Удалить ${entry.name}`}
                  sx={{ ml: 0.25 }}
                >
                  {deleting ? <CircularProgress size={12} /> : <DeleteIcon sx={{ fontSize: 15 }} />}
                </IconButton>
              </Tooltip>
            ) : null}
            {isDir ? (isOpen ? <ExpandLess sx={{ fontSize: 16 }} /> : <ExpandMore sx={{ fontSize: 16 }} />) : null}
          </ListItemButton>
          {isDir && isOpen ? renderEntries(entry.path, depth + 1) : null}
        </React.Fragment>
      );
    });
  };

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          px: 1.25,
          height: 36,
          minHeight: 36,
          boxSizing: 'border-box',
          borderBottom: '1px solid',
          borderColor: 'divider',
          flexShrink: 0,
        }}
      >
        <Typography
          variant="caption"
          sx={{ fontWeight: 600, color: muted, letterSpacing: 0.03, lineHeight: 1 }}
        >
          FILES
        </Typography>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
          <Tooltip title="Новый файл">
            <IconButton
              size="small"
              onClick={() => void handleCreateFile()}
              aria-label="Новый файл"
              sx={{ width: 28, height: 28 }}
            >
              <NoteAddIcon sx={{ fontSize: 16 }} />
            </IconButton>
          </Tooltip>
          <Tooltip title="Новая папка">
            <IconButton
              size="small"
              onClick={() => void handleCreateFolder()}
              aria-label="Новая папка"
              sx={{ width: 28, height: 28 }}
            >
              <CreateNewFolderIcon sx={{ fontSize: 16 }} />
            </IconButton>
          </Tooltip>
          <Tooltip title="Обновить">
            <IconButton
              size="small"
              onClick={() => void loadDir('.')}
              aria-label="Обновить дерево"
              sx={{ width: 28, height: 28 }}
            >
              <RefreshIcon sx={{ fontSize: 16 }} />
            </IconButton>
          </Tooltip>
        </Box>
      </Box>
      <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
        <List dense disablePadding>
          {renderEntries('.', 0)}
        </List>
      </Box>
    </Box>
  );
}
