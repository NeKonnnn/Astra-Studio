import { matchLocalIntent } from '@/voiceAssistant/intentMatcher';

describe('matchLocalIntent gallery navigation', () => {
  it('opens the agents gallery tab', () => {
    expect(matchLocalIntent('открой галерею агентов')?.params?.path).toBe('/gallery?tab=agents');
    expect(matchLocalIntent('покажи страницу агентов')?.params?.path).toBe('/gallery?tab=agents');
  });

  it('opens skills, plugins and knowledge-base gallery tabs', () => {
    expect(matchLocalIntent('открой галерею скиллов')?.params?.path).toBe('/gallery?tab=skills');
    expect(matchLocalIntent('открой галерею навыков')?.params?.path).toBe('/gallery?tab=skills');
    expect(matchLocalIntent('открой галерею плагинов')?.params?.path).toBe('/gallery?tab=plugins');
    expect(matchLocalIntent('открой галерею базы знаний')?.params?.path).toBe(
      '/gallery?tab=knowledge-bases',
    );
    expect(matchLocalIntent('открой галерею баз знаний')?.params?.path).toBe(
      '/gallery?tab=knowledge-bases',
    );
  });

  it('keeps tools-panel commands separate from the gallery', () => {
    expect(matchLocalIntent('открой навыки')?.id).toBe('openToolsPanel');
    expect(matchLocalIntent('открой базы знаний')?.id).toBe('openToolsPanel');
    expect(matchLocalIntent('открой голосового помощника')?.params?.panel).toBe('voice-assistant');
  });

  it('understands synonyms, fillers and small recognition errors', () => {
    expect(matchLocalIntent('покажи список агентов')?.params?.path).toBe('/gallery?tab=agents');
    expect(matchLocalIntent('пожалуйста открой галерею агентов')?.params?.path).toBe(
      '/gallery?tab=agents',
    );
    expect(matchLocalIntent('открой галерею агентоф')?.params?.path).toBe('/gallery?tab=agents');
    expect(matchLocalIntent('открой пожалуйста настройки чатов')?.params?.section).toBe('chats');
  });

  it('does not treat a nearby short word as stop', () => {
    expect(matchLocalIntent('стол')).toBeNull();
    expect(matchLocalIntent('стоп')?.id).toBe('stopGeneration');
  });

  it('keeps a free question unmatched', () => {
    expect(matchLocalIntent('какая погода в москве')).toBeNull();
  });

  it('lists and enables MCP servers by voice', () => {
    expect(matchLocalIntent('покажи mcp')?.id).toBe('listMcp');
    expect(matchLocalIntent('какие mcp подключены')?.id).toBe('listMcp');
    expect(matchLocalIntent('список mcp')?.id).toBe('listMcp');
    expect(matchLocalIntent('используй mcp')?.id).toBe('listMcp');
    expect(matchLocalIntent('используй mcp jira')?.id).toBe('toggleMcp');
    expect(matchLocalIntent('используй mcp jira')?.params?.server).toBe('jira');
    expect(matchLocalIntent('включи mcp jira')?.params?.enabled).toBe(true);
    expect(matchLocalIntent('открой mcp')?.params?.panel).toBe('mcp');
  });
});
