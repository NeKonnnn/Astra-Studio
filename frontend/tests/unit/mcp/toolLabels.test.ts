/**
 * @jest-environment jsdom
 */
import { toolStatusLabel } from '@/mcp/utils/toolLabels';

describe('toolStatusLabel', () => {
  it('maps browser_click to a friendly running label', () => {
    expect(toolStatusLabel({ tool: 'browser_click' }, 'running')).toMatch(/Клик/i);
  });

  it('prefers server display_labels', () => {
    expect(
      toolStatusLabel(
        {
          tool: 'browser_click',
          display_labels: { running: 'Clicking the page', completed: 'Clicked', failed: 'Failed' },
        },
        'running',
      ),
    ).toBe('Clicking the page');
  });

  it('uses subagent agent_name', () => {
    expect(
      toolStatusLabel(
        { tool: 'subagent', arguments: { agent_name: 'Research' } },
        'running',
      ),
    ).toMatch(/Research/);
  });
});
