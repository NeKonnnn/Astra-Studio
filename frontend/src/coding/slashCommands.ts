export type SlashCommand = {
  id: string;
  label: string;
  description: string;
  insert: string;
  run?: 'open-files' | 'toggle-review' | 'toggle-plan' | 'toggle-bash' | 'clear-input';
};

export const CODING_SLASH_COMMANDS: SlashCommand[] = [
  {
    id: 'workspace',
    label: '/workspace',
    description: 'Открыть файловый browser workspace',
    insert: '',
    run: 'open-files',
  },
  {
    id: 'review',
    label: '/review',
    description: 'Включить Review diffs (Accept/Reject)',
    insert: '',
    run: 'toggle-review',
  },
  {
    id: 'plan',
    label: '/plan',
    description: 'Включить Plan mode (только чтение)',
    insert: '',
    run: 'toggle-plan',
  },
  {
    id: 'bash',
    label: '/bash',
    description: 'Переключить bash approval',
    insert: '',
    run: 'toggle-bash',
  },
  {
    id: 'model',
    label: '/model ',
    description: 'Указать модель в тексте запроса',
    insert: '/model ',
  },
  {
    id: 'help',
    label: '/help',
    description: 'Список coding slash-команд',
    insert: 'Доступные команды: /workspace /review /plan /bash /model /help',
  },
];

export function filterSlashCommands(input: string): SlashCommand[] {
  const text = input.trimStart();
  if (!text.startsWith('/')) return [];
  const token = text.split(/\s/, 1)[0].toLowerCase();
  return CODING_SLASH_COMMANDS.filter(
    (c) => c.label.startsWith(token) || c.id.startsWith(token.slice(1)),
  );
}
