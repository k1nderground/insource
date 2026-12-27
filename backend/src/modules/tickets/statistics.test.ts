import { describe, it, expect } from 'vitest';
import { aggregateStatistics, statisticsCalendar } from './statistics.js';
describe('ticket statistics calendar and aggregation', () => {
  it('uses organization calendar at UTC month boundaries and leap years', () => {
    const c = statisticsCalendar(new Date('2028-03-01T01:00:00Z'), 'America/Los_Angeles');
    expect(c.currentMonth).toBe('2028-02');
    expect(c.currentDays).toBe(29);
    expect(c.previousMonth).toBe('2028-01');
    expect(c.previousDays).toBe(31);
    expect(
      statisticsCalendar(new Date('2026-11-30T20:00:00Z'), 'Asia/Krasnoyarsk').currentMonth,
    ).toBe('2026-12');
  });
  it('includes zero-result peers, preserves ties and does not expose employee names to a worker', () => {
    const input = {
      now: new Date('2026-12-10T12:00:00Z'),
      timezone: 'UTC',
      employees: [
        { id: '1', userId: 'a', name: 'A', active: true },
        { id: '2', userId: 'b', name: 'B', active: true },
        { id: '3', userId: 'c', name: 'C', active: true },
      ],
      closed: [
        { userId: 'a', at: new Date('2026-12-02T00:00:00Z') },
        { userId: 'b', at: new Date('2026-12-03T00:00:00Z') },
      ],
      inProgress: 2,
      director: true,
    };
    const d = aggregateStatistics(input);
    expect(d.completed).toBe(2);
    expect(d.leaders).toHaveLength(2);
    expect(d.laggards[0]?.name).toBe('C');
    const own = aggregateStatistics({ ...input, director: false, selectedUserId: 'a' });
    expect(own.peersAverage).toBe(0.5);
    expect(own.completed).toBe(1);
    expect(own.employees).toEqual([]);
    expect(own.leaders).toEqual([]);
    expect(aggregateStatistics({ ...input, closed: [] }).laggards).toEqual([]);
  });
});
