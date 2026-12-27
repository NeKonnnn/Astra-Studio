"""Human-readable running/done labels for MCP / coding / browser tools."""

from __future__ import annotations

from typing import Any, Dict, Optional, Tuple


# (running, completed, failed)
_LABELS: Dict[str, Tuple[str, str, str]] = {
    # Browser / computer-use (Playwright, Cursor-style MCP)
    "browser_click": ("Клик по странице", "Клик выполнен", "Ошибка клика"),
    "browser_type": ("Ввод текста", "Текст введён", "Ошибка ввода"),
    "browser_fill": ("Заполнение поля", "Поле заполнено", "Ошибка заполнения"),
    "browser_navigate": ("Переход по ссылке", "Страница открыта", "Ошибка перехода"),
    "browser_open": ("Открытие страницы", "Страница открыта", "Ошибка открытия"),
    "browser_snapshot": ("Снимок страницы", "Снимок готов", "Ошибка снимка"),
    "browser_screenshot": ("Скриншот страницы", "Скриншот готов", "Ошибка скриншота"),
    "browser_scroll": ("Прокрутка страницы", "Прокрутка выполнена", "Ошибка прокрутки"),
    "browser_press_key": ("Нажатие клавиши", "Клавиша нажата", "Ошибка клавиши"),
    "browser_select_option": ("Выбор в списке", "Опция выбрана", "Ошибка выбора"),
    "browser_hover": ("Наведение курсора", "Наведение выполнено", "Ошибка наведения"),
    "browser_wait": ("Ожидание страницы", "Ожидание завершено", "Ошибка ожидания"),
    "browser_tabs": ("Работа с вкладками", "Вкладки обновлены", "Ошибка вкладок"),
    "browser_lock": ("Блокировка браузера", "Браузер заблокирован", "Ошибка блокировки"),
    "browser_search": ("Поиск на странице", "Поиск выполнен", "Ошибка поиска"),
    "browser_get_bounding_box": ("Измерение элемента", "Размеры получены", "Ошибка измерения"),
    "browser_drag": ("Перетаскивание", "Перетаскивание выполнено", "Ошибка drag"),
    "browser_console_messages": ("Чтение консоли", "Консоль прочитана", "Ошибка консоли"),
    "browser_network_requests": ("Сеть браузера", "Сеть прочитана", "Ошибка сети"),
    "browser_handle_dialog": ("Диалог браузера", "Диалог обработан", "Ошибка диалога"),
    "browser_evaluate": ("Выполнение JS", "JS выполнен", "Ошибка JS"),
    "browser_take_screenshot": ("Скриншот страницы", "Скриншот готов", "Ошибка скриншота"),
    # Web search / fetch
    "search_web": ("Поиск в интернете", "Поиск завершён", "Ошибка поиска"),
    "web_search": ("Поиск в интернете", "Поиск завершён", "Ошибка поиска"),
    "fetch_url": ("Чтение веб-страницы", "Страница прочитана", "Ошибка чтения"),
    "fetch": ("Загрузка URL", "URL загружен", "Ошибка загрузки"),
    "brave_web_search": ("Поиск в интернете", "Поиск завершён", "Ошибка поиска"),
    "tavily_search": ("Поиск в интернете", "Поиск завершён", "Ошибка поиска"),
    # Coding agent
    "read_file": ("Чтение файла", "Файл прочитан", "Ошибка чтения файла"),
    "write_file": ("Запись файла", "Файл записан", "Ошибка записи файла"),
    "edit_file": ("Правка файла", "Файл изменён", "Ошибка правки файла"),
    "apply_patch": ("Применение патча", "Патч применён", "Ошибка патча"),
    "delete_file": ("Удаление файла", "Файл удалён", "Ошибка удаления"),
    "list_dir": ("Просмотр папки", "Папка просмотрена", "Ошибка списка"),
    "ls": ("Просмотр папки", "Папка просмотрена", "Ошибка списка"),
    "grep": ("Поиск по коду", "Поиск завершён", "Ошибка grep"),
    "glob": ("Поиск файлов", "Файлы найдены", "Ошибка glob"),
    "bash": ("Выполнение команды", "Команда выполнена", "Ошибка команды"),
    "run_terminal_cmd": ("Выполнение команды", "Команда выполнена", "Ошибка команды"),
    "shell": ("Выполнение команды", "Команда выполнена", "Ошибка команды"),
    "ask_user": ("Вопрос пользователю", "Ответ получен", "Вопрос отменён"),
    # Native / platform
    "subagent": ("Запуск субагента", "Субагент завершён", "Ошибка субагента"),
    "document_search": ("Поиск по базе знаний", "Поиск завершён", "Ошибка поиска"),
    "artifacts": ("Сборка артефакта", "Артефакт готов", "Ошибка артефакта"),
    "skill": ("Запуск навыка", "Навык выполнен", "Ошибка навыка"),
    "execute_code": ("Выполнение кода", "Код выполнен", "Ошибка кода"),
    "generate_image": ("Генерация изображения", "Изображение готово", "Ошибка генерации"),
    "generate_video": ("Генерация видео", "Видео готово", "Ошибка генерации"),
}


def _normalize_tool_name(tool: str) -> str:
    name = str(tool or "").strip()
    if not name:
        return ""
    # plugin:foo → plugin label handled separately
    if name.startswith("plugin:"):
        return name
    # server__tool or server.tool or coding:tool → bare tool
    for sep in ("__", ":", "/", "."):
        if sep in name:
            name = name.rsplit(sep, 1)[-1]
    return name.strip().lower().replace("-", "_")


def tool_display_labels(
    tool: str,
    *,
    arguments: Optional[Dict[str, Any]] = None,
    qualified_name: Optional[str] = None,
) -> Dict[str, str]:
    """Возвращает {running, completed, failed} для UI."""
    raw = str(tool or "").strip()
    qn = str(qualified_name or "").strip()
    args = arguments if isinstance(arguments, dict) else {}

    if raw.startswith("plugin:") or (qn.startswith("plugin:")):
        label = str(args.get("label") or "").strip() or raw.replace("plugin:", "") or "плагин"
        return {
            "running": f"Плагин: {label}",
            "completed": f"Плагин готов: {label}",
            "failed": f"Ошибка плагина: {label}",
        }

    key = _normalize_tool_name(raw) or _normalize_tool_name(qn)
    if key == "subagent":
        agent = str(args.get("agent_name") or "").strip()
        if agent:
            return {
                "running": f"Субагент «{agent}»",
                "completed": f"Субагент «{agent}» готов",
                "failed": f"Ошибка субагента «{agent}»",
            }

    if key in _LABELS:
        running, completed, failed = _LABELS[key]
        return {"running": running, "completed": completed, "failed": failed}

    # browser_* fallback
    if key.startswith("browser_"):
        action = key[len("browser_") :].replace("_", " ")
        return {
            "running": f"Браузер: {action}",
            "completed": f"Браузер: {action} — готово",
            "failed": f"Браузер: ошибка {action}",
        }

    pretty = raw or qn or "tool"
    return {
        "running": f"Выполняется {pretty}",
        "completed": f"Готово: {pretty}",
        "failed": f"Ошибка: {pretty}",
    }


def attach_display_labels(
    payload: Dict[str, Any],
    *,
    success: Optional[bool] = None,
) -> Dict[str, Any]:
    """Дописывает display_labels в событие mcp_tool_*."""
    if not isinstance(payload, dict):
        return payload
    if payload.get("display_labels"):
        return payload
    labels = tool_display_labels(
        str(payload.get("tool") or ""),
        arguments=payload.get("arguments") if isinstance(payload.get("arguments"), dict) else None,
        qualified_name=str(payload.get("qualified_name") or "") or None,
    )
    payload["display_labels"] = labels
    if success is False:
        payload["display_label"] = labels["failed"]
    elif success is True:
        payload["display_label"] = labels["completed"]
    else:
        payload["display_label"] = labels["running"]
    return payload
