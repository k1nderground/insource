/** Calendar arithmetic in UTC; clamp the day only when the target month lacks it. */
export function calendarPeriod(start: Date, period: 'TRIAL' | 'MONTH' | 'YEAR'): Date {
  if (!Number.isFinite(start.getTime())) throw new Error('Invalid calendar date');
  const year = start.getUTCFullYear(),
    month = start.getUTCMonth();
  const result = new Date(start);
  result.setUTCDate(1);
  result.setUTCFullYear(period === 'YEAR' ? year + 1 : year, period === 'YEAR' ? month : month + 1);
  const last = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate();
  result.setUTCDate(Math.min(start.getUTCDate(), last));
  return result;
}
