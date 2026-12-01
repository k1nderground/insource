import { expect, it } from 'vitest';
import { calendarPeriod } from './calendar.js';
it.each([
  ['2025-01-31T12:45:00.000Z', 'MONTH', '2025-02-28T12:45:00.000Z'],
  ['2024-01-31T12:45:00.000Z', 'MONTH', '2024-02-29T12:45:00.000Z'],
  ['2024-02-29T00:00:00.000Z', 'YEAR', '2025-02-28T00:00:00.000Z'],
  ['2025-12-31T00:00:00.000Z', 'TRIAL', '2026-01-31T00:00:00.000Z'],
  ['2025-03-30T23:59:59.999Z', 'MONTH', '2025-04-30T23:59:59.999Z'],
] as const)('UTC calendar %s %s', (start, period, end) =>
  expect(calendarPeriod(new Date(start), period).toISOString()).toBe(end),
);
