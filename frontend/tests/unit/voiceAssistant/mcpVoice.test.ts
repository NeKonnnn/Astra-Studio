import { extractMcpTask } from '@/voiceAssistant/mcpVoice';

describe('extractMcpTask', () => {
  it('pulls the task and named MCP server', () => {
    expect(extractMcpTask('сделай задачу создать тикет с помощью mcp jira')).toEqual({
      task: 'создать тикет',
      server: 'jira',
    });
    expect(extractMcpTask('проверь почту через mcp outlook')).toEqual({
      task: 'проверь почту',
      server: 'outlook',
    });
    expect(extractMcpTask('пожалуйста найди issue используя mcp jira')).toEqual({
      task: 'найди issue',
      server: 'jira',
    });
  });

  it('ignores bare MCP toggles and free questions', () => {
    expect(extractMcpTask('используй mcp jira')).toBeNull();
    expect(extractMcpTask('какая погода в москве')).toBeNull();
    expect(extractMcpTask('покажи mcp')).toBeNull();
  });
});
