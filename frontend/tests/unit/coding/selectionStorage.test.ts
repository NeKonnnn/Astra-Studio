/**
 * @jest-environment jsdom
 */
import {
  isCodingAllowMcpEnabled,
  isCodingBashApprovalEnabled,
  isCodingModeEnabled,
  isCodingPlanModeEnabled,
  isCodingReviewModeEnabled,
  setCodingAllowMcpEnabled,
  setCodingBashApprovalEnabled,
  setCodingModeEnabled,
  setCodingPlanModeEnabled,
  setCodingReviewModeEnabled,
} from '@/coding/selectionStorage';

describe('coding selectionStorage (local)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('stores coding mode per chatId', () => {
    expect(isCodingModeEnabled('c1')).toBe(false);
    setCodingModeEnabled('c1', true);
    expect(isCodingModeEnabled('c1')).toBe(true);
    expect(isCodingModeEnabled('c2')).toBe(false);
    expect(localStorage.getItem('astrachat_coding_mode:c1')).toBe('true');
  });

  it('stores plan mode independently', () => {
    setCodingPlanModeEnabled('c1', true);
    expect(isCodingPlanModeEnabled('c1')).toBe(true);
    expect(isCodingModeEnabled('c1')).toBe(false);
  });

  it('stores review mode independently (default off = auto-apply)', () => {
    expect(isCodingReviewModeEnabled('c1')).toBe(false);
    setCodingReviewModeEnabled('c1', true);
    expect(isCodingReviewModeEnabled('c1')).toBe(true);
    expect(isCodingPlanModeEnabled('c1')).toBe(false);
  });

  it('bash approval defaults ON and MCP allow defaults ON', () => {
    expect(isCodingBashApprovalEnabled('c1')).toBe(true);
    expect(isCodingAllowMcpEnabled('c1')).toBe(true);
    setCodingBashApprovalEnabled('c1', false);
    setCodingAllowMcpEnabled('c1', false);
    expect(isCodingBashApprovalEnabled('c1')).toBe(false);
    expect(isCodingAllowMcpEnabled('c1')).toBe(false);
  });
});
