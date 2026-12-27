import { useId } from 'react';
import type { TicketStatistics } from '@insource/shared';
const monthName = (value: string) =>
  new Date(value + '-01T00:00:00Z').toLocaleDateString('ru-RU', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
export function CompletionChart({ data }: { data: TicketStatistics }) {
  const id = useId();
  const cumulative = (values: number[]) => {
    let sum = 0;
    return values.map((value) => (sum += value));
  };
  const current = cumulative(data.currentDaily.slice(0, data.currentDay)),
    previous = cumulative(data.previousDaily);
  const days = Math.max(data.currentDaily.length, data.previousDaily.length),
    max = Math.max(2, Math.ceil(Math.max(0, ...current, ...previous) / 2) * 2);
  const x = (day: number) => 44 + ((day - 1) / (days - 1)) * 590;
  const y = (count: number) => 208 - (count / max) * 170;
  const path = (values: number[]) =>
    ['M44 208', ...values.map((value, i) => `L${x(i + 1)} ${y(value)}`)].join(' ');
  return (
    <figure className="completion-chart">
      <figcaption className="chart-legend">
        <span>
          <i className="chart-current-key" />
          {monthName(data.currentMonth)}
        </span>
        <span>
          <i className="chart-previous-key" />
          {monthName(data.previousMonth)}
        </span>
      </figcaption>
      <svg viewBox="0 0 660 250" role="img" aria-labelledby={id}>
        <title id={id}>
          Выполненные тикеты накопительным итогом: {data.completed} за текущий месяц и{' '}
          {data.previousCompleted} за прошлый
        </title>
        {[0, 0.5, 1].map((level) => (
          <g key={level}>
            <line x1="44" x2="634" y1={y(max * level)} y2={y(max * level)} className="chart-grid" />
            <text x="34" y={y(max * level) + 4} textAnchor="end">
              {Math.ceil(max * level)}
            </text>
          </g>
        ))}
        <path d={path(previous)} className="chart-previous" />
        <path d={path(current)} className="chart-current" />
        {[1, 5, 10, 15, 20, 25, days].map((day) => (
          <text key={day} x={x(day)} y="234" textAnchor="middle">
            {day}
          </text>
        ))}
        <circle cx={x(current.length)} cy={y(current.at(-1) || 0)} r="4" className="chart-point" />
      </svg>
      <p className="hint">
        По дням месяца, накопительным итогом · {data.timezone}. Завершение — после подтверждения
        клиентом или директором.
      </p>
    </figure>
  );
}
