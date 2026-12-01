# Проверка этапа 6 — 23 ноября 2026

Статус: этап 6 реализован и проверен. Этап 7 не начат.

## Реализация и утверждённые правила

Архитектура, полная матрица получателей, 18 активных и 4 резервных типа, API, WebSocket и правила доступа: [NOTIFICATIONS.md](NOTIFICATIONS.md). Подключены только реальные события тикетов, чата и связей клиентов с организациями. Уведомления о собственных действиях исключены. Директор не получает каждое сообщение чата, сотрудники — каждый свободный тикет. Уведомления о долгом ожидании подтверждения нет; COMMON ждёт бессрочно. Уведомления внутренние, без popup/звука; прежние auth-письма не дублируются.

Созданы backend-модуль notifications, consumer/dispatcher отдельного Worker, приватный realtime bridge, общие DTO/схемы и NotificationsProvider/колокольчик/страница `/notifications`. Источники используют публичный appendNotificationEvent в собственной транзакции; межмодульные обращения идут через публичные контракты. Изменены интеграционные точки tickets, chat, clients, users, organizations и audit. Существующие бизнес-модули и инфраструктура сохранены.

## MySQL, доставка и восстановление

Новая forward-only миграция `0007_notifications_outbox.sql` расширяет существующую notifications: public_id, source_event_id, уникальность события/получателя/типа, индексы списка и счётчика. Создана инфраструктурная notification_outbox. Старые миграции и исходная SQL-схема не изменены. На основном стенде применены все 7 миграций, checksum 0007 сверена с файлом.

Запись события атомарна с бизнес-операцией. Worker раз в 2 секунды обнаруживает PENDING; BullMQ служит транспортом, а MySQL — источником истины. Consumer создаёт уведомления и DELIVERED одной транзакцией. Replay не создаёт дубли, не восстанавливает скрытое и не сбрасывает прочтение. Пять неудач с backoff 1/2/4/8 секунд переводят запись в DEAD. Ручной внутренний retry требует причины и оставляет audit. Публичного emit/retry endpoint нет. Pub/Sub выполняется после commit, передаёт только идентификатор адресата; frontend сверяется с API при reconnect и периодически.

## API и безопасность

Префикс `/api/v1/notifications`:

| Метод | Путь        | Назначение                                 |
| ----- | ----------- | ------------------------------------------ |
| GET   | `/`         | Свой список, page/pageSize/state/direction |
| GET   | `/count`    | Свой счётчик непрочитанных                 |
| POST  | `/:id/read` | Прочтение, 204                             |
| POST  | `/read-all` | Массовое прочтение своих записей, 204      |
| POST  | `/:id/hide` | Логическое удаление, 204                   |

Все запросы ограничены пользователем проверенной сессии. Централизованы `notifications.read.own` и `notifications.manage.own`; мутации требуют CSRF/Origin и writable-account. BLOCKED читает, но не изменяет состояние. Admin/Support не получают доступ к чужим личным уведомлениям. Подмена UUID возвращает 404. Проверка текущих прав на связанный объект скрывает недоступные тип/содержание/ссылку. React отображает текст безопасно, внутренние пути/сообщения чата не включаются в уведомление.

Socket.IO отправляет пустой `notifications:changed` только владельцу после повторной проверки сессии. Сохраняются одноразовые билеты, Origin allowlist и отзыв доступа при logout/деактивации. Потеря realtime-подсказки компенсируется API.

## Выполненные автоматизированные проверки

| Набор                                         | Результат                        |
| --------------------------------------------- | -------------------------------- |
| Unit, HTTP, frontend (`npm test`)             | 31 тест, 8 файлов                |
| Интеграционные этапов 2–6 (`test:identity`)   | 165 тестов, 6 файлов             |
| Инфраструктурные MySQL/Redis/BullMQ/WebSocket | 3 теста                          |
| Браузер уведомлений, настоящий Chrome         | 1 сценарий                       |
| Браузер чата этапа 5, настоящий Chrome        | 1 сценарий                       |
| **Итого**                                     | **201 пройденный тест/сценарий** |

32 новых notification integration-теста используют отдельную `insource_notifications_test`; остальные identity-тесты — существующую изолированную БД. Очереди и Pub/Sub разделены по имени БД, поэтому fault injection не конкурирует с обычным Worker тестового стенда. Проверены владельцы/роли, BLOCKED/деактивация, IDOR, пагинация/счётчики/read/read-all/hide, XSS и ссылки, реальные источники/отсутствие лишних событий, rollback producer/consumer, повторная доставка, DEAD и аудируемый retry, retained failed-job, рестарт очереди, порядок блокировок, realtime/reconnect/logout. Предыдущие identity/organizations/tickets/chat наборы прошли без регрессий.

Chrome проверил счётчик и реальные WebSocket-кадры, read/hide/read-all, переход к объекту, offline/reconnect, XSS и отсутствие горизонтального overflow на 375 px. Регрессия чата проверила сообщения, файл, Enter, realtime, offline catch-up, перезагрузку и мобильную ширину. Скриншоты сохранены локально в `.test-runtime/stage6-notifications-desktop.png` и `stage6-notifications-mobile.png`.

Дополнительно прошли build shared/backend/frontend, TypeScript strict, ESLint, Prettier, git diff --check. `npm audit --omit=dev` сообщил 0 уязвимостей. Проверка файлов Git по фактическим секретам окружения не обнаружила утечек; локальные env, дампы и тестовые данные игнорируются. SHA-256 исходной SQL-схемы сохранён: `6c5ee250e7b8d64f6d827ac5f75a422f3d2d292503835c2b796867e06c0faa16`.

## Docker, Nginx и сохранность данных

Проверки выполнялись на `insource-auth-test` через `http://localhost:8082`, отдельно от рабочего `insource-nginx-verify` на `http://localhost:8080`.

- Настоящий Nginx E2E: остановленный Worker, сохранённый PENDING, возобновление и материализация уведомления, private realtime, read/hide/idempotence, IDOR, возврат клиентом на доработку, logout.
- Повторный E2E с SIGKILL Worker: событие сохранилось, уведомление доставлено после запуска.
- Принудительная смена IP backend: прежний контейнер Nginx восстановил API через Docker DNS, без своего перезапуска.
- Проверены nginx -t, SPA, скомпилированный frontend, health/ready с MySQL/Redis, защитные заголовки, Host/X-Forwarded-Proto и перезапись клиентского IP, отказ неавторизованному WebSocket, BullMQ retry и FileStorage.
- Полное пересоздание тестовых контейнеров сохранило MySQL, Redis AOF и файл; удалены только собственные маркеры проверки. Все 6 сервисов завершились с кодом 0, без OOM, затем снова запущены.
- После полного пересоздания оригинальный UUID уведомления, исходная переписка и вложение доступны; авторизованный WebSocket ping/pong через Nginx прошёл.
- MySQL/Redis/backend в production-конфигурации не публикуют порты. Новые сервисы/порты/volumes не добавлены; динамический Nginx upstream сохранён.

Перед обновлением рабочего стенда создан приватный mysqldump. После установки проверенных образов и миграции сверены количества записей в 12 исторических таблицах: users, user_sessions, organizations, organization_employees, organization_clients, tickets, ticket_assignments, ticket_status_history, platform_settings, chat_messages, message_attachments, notifications. Количества до/после совпали. Тестовые бизнес-данные на рабочем стенде не создавались, volumes не удалялись.

## Найденные и исправленные ошибки

1. Consumer ранее блокировал организацию через FOR UPDATE перед FK-проверкой пользователя: это создавало обратный порядок locks и регрессионные 500 при конкурентной работе. Исправлено публичным неблокирующим lookup минимальных фактов; добавлен детерминированный тест, полный integration-набор повторно прошёл с работающим Worker.
2. Сохранённая failed BullMQ job с прежним ID могла блокировать ручной replay после сброса attempts. Dispatcher удаляет только завершённую транспортную задачу для разрешённой PENDING записи; проверен реальный retained failed-job и audit.
3. Браузерный тест мог принять текст textarea за сохранённое сообщение, а при 429 CSRF ждать отсутствующий POST. Тест проверяет успешный HTTP-ответ и настоящий chat bubble; учитывает существующий Retry-After, включая CSRF. Другие ошибки не маскируются. Ограничения приложения/Nginx не ослаблялись; backend тестового стенда перезапускался между независимыми браузерными наборами для нового окна лимитера.

## Воспроизведение

Полная подготовка изолированного стенда и переменных — [DEVELOPMENT.md](DEVELOPMENT.md). Все команды выполняются из корня репозитория:

```sh
npm ci
npm run build
npm run typecheck
npm run lint
npm run format:check
npm test
# Изолированный test Compose с host-портами, согласно DEVELOPMENT.md:
npm run setup:notification-test
IDENTITY_TEST_ENV=.test-runtime/stage2.env npm run test:identity
node --env-file=.test-runtime/stage2.env node_modules/vitest/vitest.mjs run --config vitest.integration.config.ts
# Fixtures предварительно создаются verify:tickets и verify:chat:
npm run verify:notifications
npm run verify:notifications -- --crash
npm run test:notifications:browser
npm run test:chat:browser
# Убрать host-порты тестовых MySQL/Redis перед production-проверкой:
docker compose -p insource-auth-test --env-file .test-runtime/stage2.env -f docker-compose.yml -f docker-compose.production.yml up -d --wait --wait-timeout 150
node --env-file=.test-runtime/stage2.env scripts/verify-backend-recreation.mjs
node --env-file=.test-runtime/stage2.env scripts/verify-compose.mjs --project insource-auth-test --production --persistence
npm run verify:notifications -- --restored
npm run verify:chat -- --restored
```

Рабочий стенд:

```sh
docker compose -p insource-nginx-verify -f docker-compose.yml -f docker-compose.production.yml up --build -d --wait --wait-timeout 180
npm run verify:compose -- --project insource-nginx-verify --production
```

При ручной проверке войти существующим пользователем на `http://localhost:8080`, открыть `/notifications`; выполнить согласованное действие другим пользователем, проверить счётчик/список/read/hide, отключить сеть и восстановить связь. Не генерировать произвольные уведомления SQL-запросами и не использовать основной стенд для разрушительных тестов. Тестовый Compose после проверок остановлен без удаления volumes.

## Ограничения и будущие зависимости

Три типа подписок и CLIENT_INVITED пока являются только контрактами: производители будут подключены при реализации соответствующих бизнес-процессов. Фиктивных subscription-событий, новых email-процессов и таймера ожидания нет. Подтверждённые уведомления не очищаются автоматически: скрытие логическое, retention бессрочный. Outbox гарантирует сохранение для подключённых источников этапа 6; остальные события этапов 4–5 сохраняют прежнюю best-effort модель. Pub/Sub — подсказка, резервная сверка API выполняется каждые 15 секунд. DEAD требует диагностики и ручного действия оператора, автоматического бесконечного replay нет. Stage 7 не реализован.
