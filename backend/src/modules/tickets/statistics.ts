import type { TicketStatistics } from '@insource/shared';
export interface StatisticsEmployee {
  id: string;
  userId: string;
  name: string;
  active: boolean;
}
export function statisticsCalendar(now: Date, timezone: string) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const date = (value: Date) => {
    const parts = formatter.formatToParts(value);
    const part = (key: string) => parts.find((p) => p.type === key)!.value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  };
  const today = date(now),
    year = Number(today.slice(0, 4)),
    month = Number(today.slice(5, 7));
  const previous = new Date(Date.UTC(year, month - 2, 1));
  return {
    date,
    currentMonth: today.slice(0, 7),
    previousMonth: previous.toISOString().slice(0, 7),
    currentDay: Number(today.slice(8)),
    currentDays: new Date(Date.UTC(year, month, 0)).getUTCDate(),
    previousDays: new Date(Date.UTC(year, month - 1, 0)).getUTCDate(),
    // The buffer covers every UTC offset; exact calendar membership is checked with Intl below.
    since: new Date(previous.getTime() - 2 * 86400000),
  };
}
export function aggregateStatistics(input: {
  now: Date;
  timezone: string;
  employees: StatisticsEmployee[];
  closed: { userId: string; at: Date }[];
  inProgress: number;
  selectedUserId?: string;
  director: boolean;
}): TicketStatistics {
  const calendar = statisticsCalendar(input.now, input.timezone);
  const currentDaily = Array<number>(calendar.currentDays).fill(0),
    previousDaily = Array<number>(calendar.previousDays).fill(0);
  const counts = new Map<string, number>();
  for (const row of input.closed) {
    if (row.at > input.now) continue;
    const day = calendar.date(row.at),
      month = day.slice(0, 7),
      index = Number(day.slice(8)) - 1;
    if (month === calendar.currentMonth) counts.set(row.userId, (counts.get(row.userId) || 0) + 1);
    if (input.selectedUserId && row.userId !== input.selectedUserId) continue;
    if (month === calendar.currentMonth) currentDaily[index]!++;
    if (month === calendar.previousMonth) previousDaily[index]!++;
  }
  const active = input.employees.filter((e) => e.active);
  const peers = active.filter((e) => e.userId !== input.selectedUserId);
  const ranked = active.map((e) => ({
    id: e.id,
    name: e.name,
    completed: counts.get(e.userId) || 0,
  }));
  const max = Math.max(0, ...ranked.map((e) => e.completed)),
    min = Math.min(...ranked.map((e) => e.completed));
  return {
    timezone: input.timezone,
    currentMonth: calendar.currentMonth,
    previousMonth: calendar.previousMonth,
    currentDay: calendar.currentDay,
    currentDaily,
    previousDaily,
    completed: currentDaily.reduce((a, b) => a + b, 0),
    previousCompleted: previousDaily.reduce((a, b) => a + b, 0),
    inProgress: input.inProgress,
    peersAverage: peers.length
      ? peers.reduce((sum, e) => sum + (counts.get(e.userId) || 0), 0) / peers.length
      : null,
    employees: input.director
      ? input.employees.map(({ id, name, active }) => ({ id, name, active }))
      : [],
    leaders: input.director && max > 0 ? ranked.filter((e) => e.completed === max) : [],
    laggards: input.director && max > 0 ? ranked.filter((e) => e.completed === min) : [],
  };
}
