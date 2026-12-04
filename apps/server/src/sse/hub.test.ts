import { describe, expect, it } from 'vitest';
import { boardChannel, createHub, taskChannel, type HubEvent } from './hub';

describe('hub', () => {
  it('delivers an event to every subscriber of that channel only', () => {
    const hub = createHub();
    const a: HubEvent[] = [];
    const b: HubEvent[] = [];
    const other: HubEvent[] = [];
    hub.subscribe(taskChannel(1), (e) => a.push(e));
    hub.subscribe(taskChannel(1), (e) => b.push(e));
    hub.subscribe(taskChannel(2), (e) => other.push(e));

    hub.publish(taskChannel(1), { type: 'task.updated', data: { id: 1 } });

    expect(a).toEqual([{ type: 'task.updated', data: { id: 1 } }]);
    expect(b).toEqual(a);
    expect(other).toEqual([]);
  });

  it('stops delivering after unsubscribe', () => {
    const hub = createHub();
    const seen: HubEvent[] = [];
    const unsubscribe = hub.subscribe(boardChannel('p1'), (e) => seen.push(e));
    unsubscribe();
    hub.publish(boardChannel('p1'), { type: 'task.updated', data: {} });
    expect(seen).toEqual([]);
  });

  it('one failing subscriber does not stop the others or the publisher', () => {
    const hub = createHub();
    const seen: HubEvent[] = [];
    hub.subscribe(boardChannel('p1'), () => {
      throw new Error('broken connection');
    });
    hub.subscribe(boardChannel('p1'), (e) => seen.push(e));
    expect(() => hub.publish(boardChannel('p1'), { type: 'x', data: 1 })).not.toThrow();
    expect(seen).toHaveLength(1);
  });

  it('keeps board and task channels apart even for equal ids', () => {
    expect(boardChannel('7')).not.toBe(taskChannel(7));
  });
});
