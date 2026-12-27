/** Human-readable running / done labels for MCP & coding tools (Cursor-style). */

type LabelTriple = { running: string; completed: string; failed: string };

const LABELS: Record<string, LabelTriple> = {
  browser_click: { running: 'Клик по странице', completed: 'Клик выполнен', failed: 'Ошибка клика' },
  browser_type: { running: 'Ввод текста', completed: 'Текст введён', failed: 'Ошибка ввода' },
  browser_fill: { running: 'Заполнение поля', completed: 'Поле заполнено', failed: 'Ошибка заполнения' },
  browser_navigate: { running: 'Переход по ссылке', completed: 'Страница открыта', failed: 'Ошибка перехода' },
  browser_open: { running: 'Открытие страницы', completed: 'Страница открыта', failed: 'Ошибка открытия' },
  browser_snapshot: { running: 'Снимок страницы', completed: 'Снимок готов', failed: 'Ошибка снимка' },
  browser_screenshot: { running: 'Скриншот страницы', completed: 'Скриншот готов', failed: 'Ошибка скриншота' },
  browser_take_screenshot: { running: 'Скриншот страницы', completed: 'Скриншот готов', failed: 'Ошибка скриншота' },
  browser_scroll: { running: 'Прокрутка страницы', completed: 'Прокрутка выполнена', failed: 'Ошибка прокрутки' },
  browser_press_key: { running: 'Нажатие клавиши', completed: 'Клавиша нажата', failed: 'Ошибка клавиши' },
  browser_select_option: { running: 'Выбор в списке', completed: 'Опция выбрана', failed: 'Ошибка выбора' },
  browser_hover: { running: 'Наведение курсора', completed: 'Наведение выполнено', failed: 'Ошибка наведения' },
  browser_wait: { running: 'Ожидание страницы', completed: 'Ожидание завершено', failed: 'Ошибка ожидания' },
  browser_tabs: { running: 'Работа с вкладками', completed: 'Вкладки обновлены', failed: 'Ошибка вкладок' },
  browser_lock: { running: 'Блокировка браузера', completed: 'Браузер заблокирован', failed: 'Ошибка блокировки' },
  browser_search: { running: 'Поиск на странице', completed: 'Поиск выполнен', failed: 'Ошибка поиска' },
  browser_drag: { running: 'Перетаскивание', completed: 'Перетаскивание выполнено', failed: 'Ошибка drag' },
  browser_evaluate: { running: 'Выполнение JS', completed: 'JS выполнен', failed: 'Ошибка JS' },
  search_web: { running: 'Поиск в интернете', completed: 'Поиск завершён', failed: 'Ошибка поиска' },
  web_search: { running: 'Поиск в интернете', completed: 'Поиск завершён', failed: 'Ошибка поиска' },
  brave_web_search: { running: 'Поиск в интернете', completed: 'Поиск завершён', failed: 'Ошибка поиска' },
  tavily_search: { running: 'Поиск в интернете', completed: 'Поиск завершён', failed: 'Ошибка поиска' },
  fetch_url: { running: 'Чтение веб-страницы', completed: 'Страница прочитана', failed: 'Ошибка чтения' },
  fetch: { running: 'Загрузка URL', completed: 'URL загружен', failed: 'Ошибка загрузки' },
  read_file: { running: 'Чтение файла', completed: 'Файл прочитан', failed: 'Ошибка чтения файла' },
  write_file: { running: 'Запись файла', completed: 'Файл записан', failed: 'Ошибка записи файла' },
  edit_file: { running: 'Правка файла', completed: 'Файл изменён', failed: 'Ошибка правки файла' },
  apply_patch: { running: 'Применение патча', completed: 'Патч применён', failed: 'Ошибка патча' },
  delete_file: { running: 'Удаление файла', completed: 'Файл удалён', failed: 'Ошибка удаления' },
  list_dir: { running: 'Просмотр папки', completed: 'Папка просмотрена', failed: 'Ошибка списка' },
  ls: { running: 'Просмотр папки', completed: 'Папка просмотрена', failed: 'Ошибка списка' },
  grep: { running: 'Поиск по коду', completed: 'Поиск завершён', failed: 'Ошибка grep' },
  glob: { running: 'Поиск файлов', completed: 'Файлы найдены', failed: 'Ошибка glob' },
  bash: { running: 'Выполнение команды', completed: 'Команда выполнена', failed: 'Ошибка команды' },
  shell: { running: 'Выполнение команды', completed: 'Команда выполнена', failed: 'Ошибка команды' },
  run_terminal_cmd: { running: 'Выполнение команды', completed: 'Команда выполнена', failed: 'Ошибка команды' },
  ask_user: { running: 'Вопрос пользователю', completed: 'Ответ получен', failed: 'Вопрос отменён' },
  subagent: { running: 'Запуск субагента', completed: 'Субагент завершён', failed: 'Ошибка субагента' },
  document_search: { running: 'Поиск по базе знаний', completed: 'Поиск завершён', failed: 'Ошибка поиска' },
  artifacts: { running: 'Сборка артефакта', completed: 'Артефакт готов', failed: 'Ошибка артефакта' },
  skill: { running: 'Запуск навыка', completed: 'Навык выполнен', failed: 'Ошибка навыка' },
  execute_code: { running: 'Выполнение кода', completed: 'Код выполнен', failed: 'Ошибка кода' },
  generate_image: { running: 'Генерация изображения', completed: 'Изображение готово', failed: 'Ошибка генерации' },
  generate_video: { running: 'Генерация видео', completed: 'Видео готово', failed: 'Ошибка генерации' },
};

function normalizeToolName(tool?: string | null, qualified?: string | null): string {
  const raw = String(tool || qualified || '').trim();
  if (!raw) return '';
  if (raw.startsWith('plugin:')) return raw;
  let name = raw;
  for (const sep of ['__', ':', '/', '.'] as const) {
    if (name.includes(sep)) name = name.split(sep).pop() || name;
  }
  return name.trim().toLowerCase().replace(/-/g, '_');
}

export type ToolLabelInput = {
  tool?: string | null;
  qualified_name?: string | null;
  arguments?: Record<string, unknown> | null;
  display_labels?: { running?: string; completed?: string; failed?: string } | null;
  display_label?: string | null;
};

function resolveTriple(input: ToolLabelInput): LabelTriple {
  const fromServer = input.display_labels;
  if (
    fromServer &&
    (fromServer.running || fromServer.completed || fromServer.failed)
  ) {
    return {
      running: fromServer.running || fromServer.completed || input.tool || 'tool',
      completed: fromServer.completed || fromServer.running || input.tool || 'tool',
      failed: fromServer.failed || fromServer.completed || input.tool || 'tool',
    };
  }

  const raw = String(input.tool || '').trim();
  const args = input.arguments || {};

  if (raw.startsWith('plugin:')) {
    const label =
      (typeof args.label === 'string' && args.label.trim()) ||
      raw.replace(/^plugin:/, '') ||
      'плагин';
    return {
      running: `Плагин: ${label}`,
      completed: `Плагин готов: ${label}`,
      failed: `Ошибка плагина: ${label}`,
    };
  }

  const key = normalizeToolName(input.tool, input.qualified_name);
  if (key === 'subagent') {
    const agent =
      typeof args.agent_name === 'string' && args.agent_name.trim()
        ? args.agent_name.trim()
        : '';
    if (agent) {
      return {
        running: `Субагент «${agent}»`,
        completed: `Субагент «${agent}» готов`,
        failed: `Ошибка субагента «${agent}»`,
      };
    }
  }

  if (key === 'skill') {
    const skill = typeof args.skill === 'string' && args.skill.trim() ? args.skill.trim() : '';
    if (skill) {
      return {
        running: `Навык ${skill}`,
        completed: `Навык ${skill} готов`,
        failed: `Ошибка навыка ${skill}`,
      };
    }
  }

  if (key && LABELS[key]) return LABELS[key];

  if (key.startsWith('browser_')) {
    const action = key.slice('browser_'.length).replace(/_/g, ' ');
    return {
      running: `Браузер: ${action}`,
      completed: `Браузер: ${action} — готово`,
      failed: `Браузер: ошибка ${action}`,
    };
  }

  const pretty = raw || String(input.qualified_name || '').trim() || 'tool';
  return {
    running: pretty,
    completed: pretty,
    failed: pretty,
  };
}

/** Подпись для running / completed / failed состояния. */
export function toolStatusLabel(
  input: ToolLabelInput,
  status: 'running' | 'completed' | 'failed',
): string {
  if (status === 'running' && typeof input.display_label === 'string' && input.display_label.trim()) {
    // backend кладёт running label в display_label на start
    const triple = resolveTriple(input);
    // если display_label совпадает с completed/failed чужого события — не мешаем
    if (input.display_label === triple.completed || input.display_label === triple.failed) {
      return triple.running;
    }
  }
  const triple = resolveTriple(input);
  return triple[status];
}

/** Короткое имя для списков (без «Выполняется»). */
export function toolShortName(input: ToolLabelInput): string {
  return toolStatusLabel(input, 'completed').replace(/^(Готово:\s*|Результат\s+)/i, '') ||
    String(input.tool || input.qualified_name || 'tool');
}
