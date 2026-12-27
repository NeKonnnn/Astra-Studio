import { normalizeSpeechText } from './wakeWord';

const QUESTION_START =
  /^(что|кто|как|где|когда|почему|зачем|сколько|какой|какая|какие|какое|чем|куда|откуда)(?=\s|$)/;

const COMMAND_START =
  /^(открой|открыть|создай|создать|удали|удалить|выбери|включи|выключи|отключи|покажи|перейди|напиши|отправь|скажи|найди|поиск|ищи|сбрось|убери|очисти|прочитай|озвучь|останови|стоп|прекрати|подключи|используй|поставь|новый|закрой|хватит|настройки|инструменты|проект|агент|транскрибатор|конструктор|без|disable|enable|send|write|new|delete|stop)(?=\s|$)/;

/** Свободный вопрос не гоняем через второй LLM-разбор команды. */
export function looksLikeVoiceCommand(raw: string): boolean {
  const text = normalizeSpeechText(raw);
  if (!text) return false;
  if (QUESTION_START.test(text)) return false;
  return COMMAND_START.test(text);
}

const COMPLETE_SHORT =
  /^(стоп|хватит|настройки|инструменты|транскрибатор|конструктор|stop|disable)$/;

const NEEDS_OBJECT =
  /^(открой|открыть|создай|создать|удали|удалить|выбери|включи|выключи|отключи|покажи|перейди|напиши|отправь|скажи|найди|поиск|ищи|сбрось|убери|очисти|прочитай|озвучь|останови|прекрати|подключи|используй|поставь|новый|закрой|проект|агент|без|enable|send|write|new|delete)$/;

/** Одно слово-глагол: Web Speech часто финализирует его до конца фразы. */
export function looksLikeIncompleteVoiceCommand(raw: string): boolean {
  const text = normalizeSpeechText(raw);
  if (!text || text.includes(' ')) return false;
  if (COMPLETE_SHORT.test(text)) return false;
  return NEEDS_OBJECT.test(text);
}
