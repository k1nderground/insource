# REST API InSource — этап 2

Base URL `/api/v1`. JSON body, строгие схемы shared/src/identity.ts. Unknown/protected fields → 400 INVALID_INPUT. Ошибка: `{error:{code,message,requestId}}`. Пароли, token hashes, raw session ID и служебные поля пользователей не выдаются. Cookie устанавливается через Set-Cookie, не JSON. Все identity-ответы `Cache-Control: no-store`.

## CSRF и cookies

Перед каждым POST/PATCH/DELETE вызовите `GET /auth/csrf` с `credentials: include`. Он устанавливает HttpOnly nonce cookie и возвращает `{csrfToken}`. Следующий запрос отправляет `X-CSRF-Token`, тот же cookie jar и разрешённый Origin. После login/отзыва session token CSRF необходимо получить заново. Frontend API client делает это автоматически; localStorage не используется. Пропуск проверки, чужой Origin, неверный или старый HMAC → 403 CSRF_REJECTED. Это относится и к login/recovery/activation/logout.

## Auth

| Метод / URL                  | JSON body                    | Ответ / поведение                                                                                           |
| ---------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------- |
| GET /auth/csrf               | —                            | 200 `{csrfToken}` + nonce cookie                                                                            |
| POST /auth/login             | `{email,password}`           | 200 `{user}` + HttpOnly session cookie; предыдущая сессия отзывается                                        |
| GET /auth/session            | —                            | 200 `{user,sessionId}` либо 401 UNAUTHENTICATED                                                             |
| POST /auth/logout            | —                            | 204; отзыв текущей сессии и очистка cookie, включая устаревшую                                              |
| POST /auth/password/recovery | `{email}`                    | Всегда 202 `{message}` для валидного запроса; неизвестность/неподтверждённая почта/cooldown не раскрываются |
| POST /auth/password/reset    | `{token,password}`           | 204, все сессии и остальные ссылки отзываются                                                               |
| POST /auth/email/resend      | `{email}`                    | 202 одинаково для всех валидных адресов; PENDING получает подходящее verification/activation письмо         |
| POST /auth/email/verify      | `{token}`                    | 204; подтверждает первоначальный или новый email, отзывает сессии                                           |
| POST /auth/activation        | `{token,password,firstName}` | 204; PENDING без пароля задаёт собственный пароль и подтверждает email                                      |

Токены: 43 символа base64url (32 random bytes). Email/activation TTL 7 дней; reset TTL 30 минут. Resend/recovery cooldown 5 минут. Использованная, просроченная, отозванная ссылка или неподходящий purpose → 400 INVALID_LINK. Raw token берётся из fragment почтовой ссылки и передаётся POST body; не помещать его в query string/логи.

Неверный пароль, неизвестный пользователь, PENDING/DELETED или security lockout → одинаковый 401 INVALID_CREDENTIALS. BLOCKED с верным паролем входит в режиме чтения; причина блокировки видна только ему после аутентификации. Одна активная сессия, без автоматического TTL согласно утверждённой политике.

## Users

| Метод / URL                     | JSON body                                                   | Разрешения и ответ                                                                                 |
| ------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| GET /users/me                   | —                                                           | Аутентификация; 200 `{user}`                                                                       |
| PATCH /users/me                 | Непустой объект из `{firstName,lastName,phone,companyName}` | profile.update.own; 200 `{user}`                                                                   |
| POST /users/me/password         | `{currentPassword,newPassword}`                             | password.change.own; 204, все сессии завершены, cookie очищен                                      |
| POST /users/me/email-change     | `{email,currentPassword}`                                   | profile.update.own; 202, письмо на новый адрес; до подтверждения старый адрес остаётся             |
| GET /users/me/sessions          | —                                                           | sessions.read.own; 200 `{sessions:[{id,current,ip,userAgent,createdAt,lastActivityAt,expiresAt}]}` |
| DELETE /users/me/sessions/:id   | —                                                           | sessions.revoke.own; 204, только собственная сессия; неизвестный/чужой ID не раскрывается          |
| POST /users/:id/sessions/revoke | —                                                           | sessions.revoke.any, только PLATFORM_ADMIN; id — public UUID пользователя; 204                     |

Профиль: `{id,email,role,firstName,lastName,phone,companyName,emailVerified,status,readOnly,blockedReason,mustChangePassword,permissions}`. `id` — public UUID, не внутренний MySQL ID. `sessionId`/session list IDs — идентификаторы истории сессий, не секретные bearer tokens.

BLOCKED → чтение разрешено, модификации → 403 ACCOUNT_READ_ONLY. Logout разрешён. must_reset_password → обычные операции запрещены с 403 PASSWORD_CHANGE_REQUIRED; смена собственного пароля с текущим паролем разрешена. Своя базовая информация /auth/session и /users/me доступна для отображения состояния.

Пользователь не может передать role, status, organizationId, permissions, password_hash, email или другие служебные поля в PATCH. Смена email — отдельный подтверждаемый процесс. Support Staff не может отзывать чужие сессии или получать platform.write. Повышение роли через frontend/API невозможно.

Внутренние методы создания пользователей не имеют публичных маршрутов. POST /auth/register отсутствует (404). Первый администратор — только bootstrap CLI, описание в AUTHENTICATION.md.

## Прочая инфраструктура

- GET /health/live → 200 `{status:"ok",service:"insource"}`.
- GET /health/ready → 200/503 `{status:"ok"|"degraded",service:"insource",dependencies:{mysql:boolean,redis:boolean}}`.
- Socket.IO `/socket.io`: публичное диагностическое system:ping `{message:string}` → system:pong. Tenant/chat/notification events не реализованы и не выдают данные пользователя. Защищённые realtime-события будущих этапов должны подключать SocketAccess и проверку актуальной сессии/tenant policy.

Общие security headers, allowlist CORS, HTTP/IP/Redis limits и Nginx действуют дополнительно. Примеры полного тестирования через настоящий reverse proxy — scripts/verify-identity.mjs; скрипт отказывается создавать fixtures вне отдельной локальной *_test БД.

## Организации и сотрудники (этап 3)

Контракты 22 новых маршрутов, ограничения ролей, коды ошибок и форматы запросов: [ORGANIZATIONS.md](ORGANIZATIONS.md#api). Все мутации используют тот же CSRF/cookie механизм. Публичного endpoint создания организации после оплаты нет.

## Система тикетов — этап 4

Семь маршрутов и десять действий жизненного цикла, payload/version, пагинация, фильтры и матрица прав: [TICKETS.md](TICKETS.md#api). Общие тикеты ожидают бессрочно; endpoint продления и таймерного закрытия отсутствуют.

## Переписка и вложения — этап 5

REST `/chat/:id/messages`, metadata/download `/chat/:id/attachments/:attachmentId`, участие `/chat/:id/support/request|join`, одноразовый `/auth/realtime-ticket`. Контракты, статусы ответов, multipart, keyset-пагинация и Socket.IO: [CHAT_AND_FILES.md](CHAT_AND_FILES.md#api). Публичных файловых URL и универсального socket send нет.

## Уведомления — этап 6

GET `/api/v1/notifications/`, GET `/api/v1/notifications/count`, POST `/:id/read`, `/read-all`, `/:id/hide` под тем же префиксом. Только владелец сессии, CSRF для мутаций, логическое удаление. Полные query/DTO/ошибки и матрица: [NOTIFICATIONS.md](NOTIFICATIONS.md#api). Публичного создания событий/replay нет.

## Этап 7: тарифы и подписки

Полные контракты и матрица: [BILLING.md](BILLING.md). `/api/v1/tariffs` предоставляет опубликованный каталог, версии, состояния и запланированные изменения; `/api/v1/subscriptions` — dashboard директора, неоплаченный запрос смены и платформенные операции с паузами/временными возможностями/корректировками. Параметры org/id публичные UUID, scheduled change id — положительный integer исходной таблицы. Strict shared schemas; мутации с CSRF и backend RBAC; владельцы организаций проверяются существующей policy. Поиск/история paginated page/pageSize, не произвольный recipient/userId.

Денежные значения — десятичная строка, даты ISO UTC, исторические версии неизменяемы. Future paid period отображается waiting; paused дата имеет явные effectiveStartsAt/effectiveEndsAt. Бесплатной смены тарифа, публичного payment confirmation/renewal и новых WS-каналов нет. Уведомления подписок используют прежний приватный notifications:changed и outbox.

## Платёжные заказы и СБП

Маршруты `/api/v1/payments` и условия доступа описаны в [PAYMENTS.md](PAYMENTS.md). Т-Банк подключается только в изолированном режиме DEMO.

## Административная панель

[ADMINISTRATION.md](ADMINISTRATION.md) описывает маршруты `/api/v1/admin`, доступ к глобальным карточкам тикетов, биллинг и административные финансовые операции.

## Экспорт организаций

API, права и фоновое выполнение описаны в [STAGE_11_VERIFICATION.md](STAGE_11_VERIFICATION.md). Раздел администратора доступен по `/admin/exports`.

## Рейтинг клиентов

Маршруты ratings, двухуровневая формула и правила анонимности описаны в [STAGE_12_VERIFICATION.md](STAGE_12_VERIFICATION.md).

## Общая поддержка — этап 13.5

Отдельно от `/chat/:id/support/request|join` добавлены:

| Метод | Путь после `/api/v1`    | Назначение                                                    |
| ----- | ----------------------- | ------------------------------------------------------------- |
| GET   | `/support/me`           | Собственная переписка и read-only                             |
| POST  | `/support/me`           | Начать переписку/привязать текущий вход, CSRF                 |
| GET   | `/support/?page=1`      | Входящие для Support Staff/администратора, по 20 строк        |
| GET   | `/support/:id/messages` | История, `before`/`after`/`limit` (до 100)                    |
| POST  | `/support/:id/messages` | JSON `{clientMessageId, body}`; текст до 16000 символов, CSRF |

Чужая переписка доступна только платформенным ролям с обязательным `platformReason` (10–1000 символов), чтение и ответы аудируются. Отвечать другим пользователям может только Support Staff. BLOCKED сохраняет чтение. Обычный пользователь получает только сообщения текущей серверной сессии входа. Защита повторной отправки — уникальный client message ID для автора и переписки; повтор с иным содержимым/из прежнего входа возвращает 409. Публичных маршрутов, файлов, статусов закрытия, новых socket-событий и уведомлений нет. MySQL — источник истины; интерфейс обновляет историю через API каждые 5 секунд, входящие — каждые 15 секунд.

### Статистика главной панели организации

`GET /api/v1/tickets/statistics?organizationId=<UUID>&employeeId=<seat-id>` — директору доступны вся организация и выбор сотрудника; сотруднику только собственные показатели без `employeeId`. Остальным ролям endpoint недоступен. Ответ: календарные дни текущего/предыдущего месяцев, завершения, текущая работа, среднее других активных сотрудников; список сотрудников и крайние результаты только директору. Проверка организации выполняется через штатный workAccess. Операция чтения доступна BLOCKED в рамках существующей read-only политики. Даты считаются в timezone организации, ошибки используют общий формат.
