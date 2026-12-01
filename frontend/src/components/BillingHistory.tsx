import type { TariffView } from '@insource/shared';
import { TariffCard } from '../pages/TariffsPage';
export interface BillingHistoryData {
  versions?: TariffView[];
  history: unknown[];
}
const labels: Record<string, string> = {
  'billing.change.requested': 'Запрошена смена тарифа',
  'billing.change.cancelled': 'Запрос смены отменён',
  'billing.capability.granted': 'Предоставлено временное право',
  'billing.capability.extended': 'Изменён срок временного права',
  'billing.capability.revoked': 'Временное право отозвано',
  'billing.capability.expired': 'Временное право истекло',
  'billing.tariff.created': 'Создан тариф',
  'billing.tariff.revised': 'Создана версия тарифа',
  'billing.tariff.state': 'Изменено состояние тарифа',
  'billing.tariff.scheduled': 'Запланировано изменение тарифа',
  'billing.tariff.schedule.edited': 'Изменён план тарифа',
  'billing.tariff.schedule.cancelled': 'План тарифа отменён',
  'billing.tariff.schedule.executed': 'План тарифа применён',
  'billing.pause.started': 'Началась пауза',
  'billing.pause.resumed': 'Пауза завершена',

  CREATED: 'Подписка оформлена',
  RENEWED: 'Период продлён',
  EXTENDED: 'Добавлены дни',
  DATE_CORRECTED: 'Исправлен срок',
  PAUSED: 'Отсчёт приостановлен',
  RESUMED: 'Отсчёт возобновлён',
  EXPIRED: 'Период истёк',
  TARIFF_CHANGED: 'Применена смена тарифа',
  CANCELLED: 'Отменено',
  name: 'Название',
  price: 'Стоимость',
  employeeLimit: 'Лимит сотрудников',
  endsAt: 'Окончание',
  startsAt: 'Начало',
  status: 'Состояние',
  billingPeriod: 'Период',
  supportLevel: 'Поддержка',
  features: 'Возможности',
  reason: 'Основание',
  terms: 'Условия',
  at: 'Дата',
  remainingSeconds: 'Остаток секунд',
  scope: 'Область',
  change: 'Изменение',
  tickets: 'Тикеты',
  chat: 'Чат',
  attachments: 'Вложения',
};
const reasons: Record<string, string> = {
  'Trusted payment confirmation': 'Оплата подтверждена',
  'Calendar period ended': 'Срок подписки закончился',
  'Verified one-time trial': 'Начался пробный период',
  'Funded change reached the next period': 'Оплаченная смена тарифа вступила в силу',
  'Director requested a change; payment not confirmed':
    'Директор запросил смену тарифа; ожидается оплата',
  'Director cancelled an unpaid request': 'Директор отменил неоплаченный запрос',
  'Temporary grant expired': 'Срок временного права закончился',
};
function describe(value: unknown): string {
  if (value == null) return 'Не задано';
  if (typeof value === 'string') {
    if (value.startsWith('{') || value.startsWith('[')) {
      try {
        return describe(JSON.parse(value));
      } catch {
        /* Plain historical text remains text. */
      }
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(describe).join('; ');
  if (typeof value === 'object')
    return Object.entries(value)
      .map(([key, v]) => `${labels[key] || key}: ${describe(v)}`)
      .join('; ');
  return typeof value === 'boolean' ? (value ? 'Да' : 'Нет') : String(value);
}
export function BillingHistory({ rows }: { rows: unknown[] }) {
  return rows.length ? (
    <ol className="billing-history">
      {rows.map((value, i) => {
        const h = value as Record<string, unknown>;
        const type = String(h.event_type || h.action_key || 'Операция');
        return (
          <li key={i}>
            <p>
              <strong>{labels[type] || type.replace('billing.', '')}</strong> ·{' '}
              {new Date(String(h.created_at)).toLocaleString()}
            </p>
            {h.actor_user_id != null && <p>Автор: пользователь #{String(h.actor_user_id)}</p>}
            {h.reason != null && <p>{reasons[String(h.reason)] || String(h.reason)}</p>}
            <details>
              <summary>Изменения</summary>
              <p>До: {describe(h.old_values)}</p>
              <p>После: {describe(h.new_values)}</p>
            </details>
          </li>
        );
      })}
    </ol>
  ) : (
    <p>Нет операций.</p>
  );
}
export function BillingHistoryPanel({ data }: { data: BillingHistoryData }) {
  return (
    <details open>
      <summary>Версии и история</summary>
      {data.versions?.map((t) => (
        <TariffCard key={t.versionId} tariff={t} />
      ))}
      <BillingHistory rows={data.history} />
    </details>
  );
}
