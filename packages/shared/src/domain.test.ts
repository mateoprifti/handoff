import { describe, expect, it } from 'vitest';
import { BOARD_COLUMNS, TASK_STATUSES, columnForStatus } from './domain';

describe('columnForStatus', () => {
  it('maps every status to a board column', () => {
    for (const status of TASK_STATUSES) {
      expect(BOARD_COLUMNS).toContain(columnForStatus(status));
    }
  });

  it('groups statuses as SPEC §3 describes', () => {
    expect(columnForStatus('queued')).toBe('in_progress');
    expect(columnForStatus('running')).toBe('in_progress');
    expect(columnForStatus('failed')).toBe('in_progress');
    expect(columnForStatus('needs_input')).toBe('needs_input');
    expect(columnForStatus('plan_review')).toBe('needs_input');
  });
});
