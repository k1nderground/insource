import { clientConfig } from '../config';
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code = 'API_ERROR',
    message = 'Не удалось выполнить запрос',
  ) {
    super(message);
  }
}
let rateLimitedUntil = 0;
function rememberRateLimit(response: Response) {
  if (response.status === 429) {
    const seconds = Math.min(60, Math.max(1, Number(response.headers.get('retry-after')) || 1));
    rateLimitedUntil = Math.max(rateLimitedUntil, Date.now() + seconds * 1000);
  }
}
async function cooldown(signal?: AbortSignal) {
  while (rateLimitedUntil > Date.now())
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        resolve();
      };
      const abort = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        reject(signal?.reason);
      };
      const timer = setTimeout(finish, rateLimitedUntil - Date.now());
      signal?.addEventListener('abort', abort, { once: true });
    });
}
export async function api<T>(
  path: string,
  options: { method?: string; body?: unknown; signal?: AbortSignal; responseType?: 'blob' } = {},
): Promise<T> {
  const method = options.method || 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  await cooldown(options.signal);
  if (method !== 'GET') {
    const response = await fetch(`${clientConfig.apiBase}/auth/csrf`, {
      credentials: 'include',
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    rememberRateLimit(response);
    if (!response.ok)
      throw new ApiError(
        response.status,
        response.status === 429 ? 'TOO_MANY_REQUESTS' : undefined,
      );
    headers['X-CSRF-Token'] = ((await response.json()) as { csrfToken: string }).csrfToken;
    if (options.body !== undefined && !(options.body instanceof FormData))
      headers['Content-Type'] = 'application/json';
  }
  let response: Response;
  for (let attempt = 0; ; attempt++) {
    await cooldown(options.signal);
    response = await fetch(`${clientConfig.apiBase}${path}`, {
      method,
      credentials: 'include',
      cache: 'no-store',
      headers,
      ...(options.body !== undefined
        ? { body: options.body instanceof FormData ? options.body : JSON.stringify(options.body) }
        : {}),
      signal: options.signal || AbortSignal.timeout(10000),
    });
    rememberRateLimit(response);
    if (response.status === 429 && method === 'GET' && attempt < 2) {
      await response.arrayBuffer();
      continue;
    }
    break;
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as
      { error?: { code?: string; message?: string } } | undefined;
    if (
      response.status === 403 &&
      ['ACCOUNT_READ_ONLY', 'PASSWORD_CHANGE_REQUIRED'].includes(body?.error?.code || '')
    )
      window.dispatchEvent(new Event('insource:refresh-auth'));
    if (response.status === 401 && path !== '/auth/login')
      window.dispatchEvent(new Event('insource:unauthorized'));
    throw new ApiError(
      response.status,
      response.status === 429 ? 'TOO_MANY_REQUESTS' : body?.error?.code,
    );
  }
  if (options.responseType === 'blob') return (await response.blob()) as T;
  return response.status === 204 ? (undefined as T) : (response.json() as Promise<T>);
}
export async function getHealth(signal?: AbortSignal) {
  const response = await fetch(`${clientConfig.apiBase}/health/ready`, {
    signal,
    credentials: 'include',
  });
  if (!response.ok && response.status !== 503) throw new ApiError(response.status);
  const { healthSchema } = await import('@insource/shared');
  return healthSchema.parse(await response.json());
}
export function errorMessage(error: unknown) {
  const messages: Record<string, string> = {
    SUBSCRIPTION_REQUIRED:
      'Для новых операций требуется активная подписка или временное разрешение.',
    FEATURE_UNAVAILABLE: 'Возможность не включена в действующие условия.',
    BILLING_CONFLICT: 'Условия уже изменились. Обновите страницу.',
    TARIFF_UNAVAILABLE: 'Тариф недоступен для подключения.',
    TRIAL_UNAVAILABLE: 'Пробный период уже использован или недоступен.',
    PAUSE_OVERLAP: 'Уже действует несовместимая пауза. Сначала завершите её.',
    CAPABILITY_EXPIRED: 'Временная возможность истекла. Оформите новое предоставление.',
    CHANGE_PENDING: 'Уже есть запланированная смена тарифа.',
    PAID_CHANGE: 'Оплаченная смена требует отдельного решения по оплате.',
    NOTIFICATION_NOT_FOUND: 'Уведомление недоступно.',
    CHAT_READ_ONLY: 'Переписка доступна только для чтения.',
    CHAT_NOT_FOUND: 'Переписка недоступна.',
    EMPTY_MESSAGE: 'Добавьте текст или файл.',
    MESSAGE_CONFLICT: 'Этот идентификатор сообщения уже использован с другим содержимым.',
    FILE_SIZE: 'Превышен размер файла или сообщения.',
    FILE_TYPE: 'Формат файла не разрешён или не соответствует содержимому.',
    INVALID_FILENAME: 'Недопустимое имя файла.',
    ATTACHMENT_NOT_FOUND: 'Вложение недоступно.',
    FILE_UNAVAILABLE: 'Файл временно недоступен.',
    SUPPORT_ASSIGNED: 'К переписке уже присоединился сотрудник поддержки.',
    TICKET_NOT_FOUND: 'Тикет недоступен.',
    TICKET_CONFLICT: 'Тикет уже изменён. Обновите данные и повторите действие при необходимости.',
    ORGANIZATION_REQUIRED: 'Выберите организацию для работы с тикетами.',
    REASON_REQUIRED: 'Укажите причину действия.',
    ASSIGNEE_REQUIRED: 'Выберите сотрудника.',
    ASSIGNEE_UNAVAILABLE: 'Сотрудник недоступен для назначения.',
    NO_CONNECTED_ORGANIZATIONS: 'Нужна активная подключённая организация.',
    INVALID_CATEGORY: 'Категория недоступна в выбранной организации.',
    ORGANIZATION_NOT_FOUND: 'Организация недоступна.',
    ORGANIZATION_READ_ONLY: 'Организация доступна только для чтения.',
    EMPLOYEE_LIMIT: 'Достигнут лимит сотрудников.',
    SEAT_UNAVAILABLE: 'Место уже занято.',
    ACTIVATION_REQUIRED: 'Сначала завершите подтверждение почты и активацию.',
    INVALID_ORGANIZATION_CODE: 'Код организации недействителен или регистрация отключена.',
    CONFLICT: 'Такая запись уже существует. Обновите список или выберите другое название.',
    FORBIDDEN: 'Недостаточно прав для этого действия.',
    INVALID_CREDENTIALS:
      'Неверная почта или пароль. Если вход временно ограничен, повторите позже или восстановите пароль.',
    CSRF_REJECTED: 'Сеанс запроса изменился. Повторите действие.',
    WEAK_PASSWORD:
      'Выберите более длинный и непредсказуемый пароль или парольную фразу (от 10 символов).',
    INVALID_LINK: 'Ссылка недействительна, истекла или уже использована.',
    CURRENT_PASSWORD_INVALID: 'Текущий пароль неверен.',
    ACCOUNT_READ_ONLY: 'Аккаунт доступен только для чтения.',
    PASSWORD_CHANGE_REQUIRED: 'Необходимо изменить первоначальный пароль.',
    TOO_MANY_REQUESTS: 'Слишком много запросов. Повторите позже.',
    MAIL_COOLDOWN: 'Повторная отправка доступна через 5 минут.',
    INVALID_INPUT: 'Проверьте поля формы.',
    IDENTITY_UNAVAILABLE: 'Сервис временно недоступен.',
    UNAUTHENTICATED: 'Сессия завершена. Войдите снова.',
  };
  return error instanceof ApiError
    ? messages[error.code] || 'Не удалось выполнить действие. Повторите позже.'
    : 'Не удалось связаться с сервером.';
}
