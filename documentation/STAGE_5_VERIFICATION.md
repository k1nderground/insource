# Проверка этапа 5 — 23 ноября 2026

Статус: этап 5 завершён. Функциональные, конкурентные, браузерные и Docker/Nginx проверки пройдены. Основной стенд обновлён и работает. Этап 6 не начат.

## Реализовано

В карточку тикета встроена постоянная переписка: текст, автор/роль/время, свои/чужие сообщения, безопасные ссылки, приватные файлы, отправка по Enter и перенос Shift+Enter, индикатор сохранения, ошибки/повтор с прежним clientMessageId, предыдущие страницы и восстановление после offline/reconnect. Рабочие страницы используют реальные API, без фиктивных сообщений.

Backend: chat/attachments, публичная communicationAccess tickets, post-commit hints, одноразовые WS-билеты auth, Worker reconciliation и интеграция переноса клиентских файлов. Подробные правила и матрица: [CHAT_AND_FILES.md](CHAT_AND_FILES.md). Существующие auth/session/RBAC/membership, FileStorage, Socket.IO и audit переиспользованы.

## Утверждённые решения

10 MiB на файл, 5 файлов и 25 MiB на сообщение; PNG/JPEG/PDF/UTF-8 TXT по содержимому; хранение без автоудаления, без текущей квоты организации. Клиент-владелец/текущий исполнитель/директор пишут в открытых адресованных/принятых тикетах. Другие сотрудники читают. CLOSED и непринятый COMMON — без записи. BLOCKED читает, но не пишет. Platform Admin имеет аудируемое чтение.

Поддержка присоединяется по запросу стороны; ухода/отзыва из-за закрытия страницы нет. Разрешение писать действует до CLOSED. После reopen нужен новый запрос/присоединение. Общее аудируемое чтение поддержки по ТЗ сохраняется. Запрос/присоединение — SYSTEM-сообщения в том же чате; полноценные уведомления не реализованы.

## MySQL

- `0005_ticket_chat`: публичные UUID и author snapshots chat_messages; client_message_id/request_digest и уникальность ticket/sender/key; публичный UUID message_attachments; tickets.chat_access_epoch; новая таблица ticket_chat_support_requests с FK/уникальностью ticket/epoch.
- `0006_attachment_references`: storage_key индекс вместо unique, чтобы переносить только клиентские файлы через новые message/attachment metadata, сохраняя неизменяемые байты. Чужая переписка и файлы сотрудников не копируются.
- Предыдущие миграции и insource_schema.sql не изменены. SHA-256 baseline: `6c5ee250e7b8d64f6d827ac5f75a422f3d2d292503835c2b796867e06c0faa16`.

Снимок автора сохраняется независимо от последующего имени/статуса аккаунта. История не удаляется при передаче/деактивации/закрытии/reopen. Epoch повышается атомарно с закрытием: потерянное событие не продлевает доступ поддержки.

## API и WebSocket

| Метод    | Путь                                                |
| -------- | --------------------------------------------------- |
| POST     | /api/v1/auth/realtime-ticket                        |
| GET/POST | /api/v1/chat/:id/messages                           |
| GET      | /api/v1/chat/:id/attachments/:attachmentId          |
| GET      | /api/v1/chat/:id/attachments/:attachmentId/download |
| POST     | /api/v1/chat/:id/support/request                    |
| POST     | /api/v1/chat/:id/support/join                       |

WS: chat:subscribe/unsubscribe, chat:changed/revoked, существующий system:ping/pong после авторизации. Рукопожатие без билета отвергается. REST-выданный билет одноразовый, 30 секунд, связан с серверной сессией; cookie path не расширен. Сессия/доступ проверяются при подписке, доставке подсказки и каждые 3 секунды. Сообщения идут через CSRF-защищённый REST. MySQL + keyset after/before + REST-сверка восстанавливают пропущенное; best-effort событие не является хранилищем.

## Проверки — 163 автоматизированных теста

| Набор                                 | Пройдено |
| ------------------------------------- | -------: |
| Unit/HTTP/shared/storage/frontend API |       26 |
| Авторизация этапа 2                   |       23 |
| Организации этапа 3                   |       27 |
| Тикеты этапа 4, включая хранение      |       50 |
| Чат/файлы/WS, реальные MySQL/Redis    |       33 |
| Базовая инфраструктура                |        3 |
| Headless Chrome, два пользователя     |        1 |
| Всего                                 |      163 |

Функциональный in-process HTTP limiter повышен только в отдельном объекте тестовой конфигурации, как в этапе 4. Настоящие Docker/Nginx лимиты не ослаблялись. Тесты используют local *_test БД, отдельный временный FileStorage и синтетические fixtures; не выполняют DROP/TRUNCATE/FLUSHDB или удаление чужих данных.

Проверены: текст/авторство/хронология, read-vs-write разных ролей, IDOR/CSRF/защищённые поля, одновременные новые и одинаковые clientMessageId, конфликт payload, keyset страницы/catch-up, close/reopen/transfer, BLOCKED/деактивация/disconnected membership, COMMON до/после принятия и запрет проигравшим, metadata/download/MIME/path/лимиты, 25 MiB aggregate, обрыв multipart, отказ storage и DB после записи байтов, orphan reconciliation, повтор файла без дублирования, поддержка до/после запроса/конкурентного join/закрытия/reopen, неавторизованный WS/чужая подписка/delivery/reconnect/live revoke/logout/одноразовость/истечение билета, перенос только клиентских файлов без старого чата.

Build shared/backend/frontend, TypeScript strict, ESLint и unit-наборы выполнялись фактически. Production dependency audit — 0 уязвимостей. Env-секреты проверены по точным значениям в versionable файлах: совпадений нет. Приватные env, fixtures, SQL backup, browser artifacts и реальные файлы исключены из Git.

## Сквозные и браузерные проверки

`verify:tickets` прошёл через новый Nginx/API: SMTP-активация fixtures и весь жизненный цикл этапа 4. `verify:chat -- --persistence` проверил авторизованный WS через Nginx, post-commit realtime, offline catch-up, multipart retry, приватное скачивание/401 без сессии, поддержку по запросу, прекращение записи при close и отсутствие восстановления при reopen. Реальное вложение и сообщение сохранились после пересоздания backend/Worker; новый WS снова доставил сообщение. Logout проверяет существующий 204.

Headless Chrome с двумя изолированными контекстами: клиент создал тикет через UI, отправил XSS-строку и файл; выбор файла отменён и тот же файл выбран повторно; файл скачан; сотрудник принял тикет и ответил Enter, клиент получил реальный WS frame без перезагрузки. При offline клиента сотрудник сохранил сообщение, после восстановления связи клиент увидел пропущенное. XSS не создал img и не выполнил JS. Карточка/чат проверены на 1280 и 375 px, horizontal scrollWidth=375 на мобильном. Reload сохранил переписку. Снимки `.test-runtime/stage5-chat-desktop.png` и `stage5-chat-mobile.png` содержат только синтетические данные; auth trace не записывается.

## Docker/Nginx и сохранность данных

Production Compose фактически запущен: MySQL/Redis/backend/frontend(Nginx)/Mailpit имеют healthy; Worker работает и выполняет задания, migrate завершён с 0. Host-порты MySQL/Redis/backend закрыты. Проверены SPA/assets/API readiness, security headers, Host/X-Forwarded-Proto/клиентский IP, отказ неавторизованному WS, BullMQ retry и FileStorage.

Регрессия динамического DNS: прежний IP backend занят временным fixture-контейнером, backend получил другой IP, неизменённый Nginx восстановил API. `verify-compose --production --persistence` подтвердил MySQL/Redis AOF/private volume после полного пересоздания. Удалены только собственные marker-записи/файлы. Все шесть сервисов корректно остановились с exit=0 и затем запустились повторно. `verify:chat -- --restored` после полного пересоздания прочитал **исходные** сообщение и вложение и проверил авторизованный WS ping/pong через Nginx.

Основной `insource-nginx-verify` обновлён теми же проверенными образами после приватной SQL-копии. Шесть миграций applied, checksum 0005/0006 совпадают с исходниками. Количества users/sessions/organizations/employees/clients/tickets/assignments/history/platform_settings/chat_messages/message_attachments совпали до и после обновления. Тестовые аккаунты не создавались в основной БД. Новый chat API без сессии отвечает 401; приложение доступно http://localhost:8080. В новых runtime-логах нет error/fatal приложения и critical Nginx. Тестовый проект остановлен без удаления контейнеров/volumes; основной оставлен работающим.

## Найдено и исправлено

- Лимит параллельной буферизации сначала затрагивал JSON-сообщения; теперь применяется только к multipart, конкурентные текстовые отправки проходят.
- Сохранение исходного filename в multipart включено для явного отклонения путей; файловый путь всё равно генерируется сервером.
- Ошибки распознавания усечённых сигнатур возвращают 415; бинарные данные не принимаются как TXT.
- Откат metadata/storage удаляет только новые байты; Worker устраняет crash-orphans, не удаляя referenced файлы и копии.
- На повторной реальной UI-проверке обнаружен burst запросов и rate limit при catch-up. Realtime hints объединяются, catch-up/права получаются одним запросом, GET соблюдает Retry-After; мутации автоматически не повторяются. Nginx возвращает 429 вместо общего 503 и корректный Retry-After, сохраняя прежние лимиты.
- При временной сетевой ошибке уже полученная история остаётся видимой; сообщение об ошибке синхронизации очищается после восстановления. При реальном отзыве доступа данные очищаются.
- SQL error не логирует текст сообщения/запроса: централизованный logger пишет только безопасный код/requestId.
- Перенос §7.6 теперь учитывает клиентские файлы; прежнее поведение этапа 4 без вложений расширено через публичный контракт, а не чтение чужих таблиц.
- Сброс native file input позволяет повторно выбрать тот же файл после удаления из списка; проверено в браузере.
- В E2E уточнены locator по доступной роли select/textarea и правильный logout 204; это исправления тестового harness, а не обход проверки.

## Воспроизведение

Существующий `.test-runtime/stage2.env` не перезаписывать. Первоначальная настройка: DEVELOPMENT.md / npm run setup:identity-test.

```sh
docker compose -p insource-auth-test --env-file .test-runtime/stage2.env -f docker-compose.yml -f docker-compose.production.yml -f infrastructure/docker/compose.identity-test.yml up --build -d --wait --wait-timeout 180
IDENTITY_TEST_ENV=.test-runtime/stage2.env npm run test:chat
IDENTITY_TEST_ENV=.test-runtime/stage2.env npm run test:identity
npm test
node --env-file=.test-runtime/stage2.env ./node_modules/vitest/vitest.mjs run --config vitest.integration.config.ts
npm run build
npm run typecheck
npm run lint
npm run format:check
npm run verify:tickets
npm run verify:chat -- --persistence
npm run test:chat:browser
```

Браузерный набор использует установленный Chrome. Для bundled Chromium: `npx playwright install chromium`, затем `PLAYWRIGHT_CHANNEL=chromium npm run test:chat:browser`. При независимых длинных E2E-наборах соблюдайте Retry-After/окна лимитера; перезапускать допустимо только backend собственного тестового проекта, ограничения не отключать.

Для проверки закрытых портов/полного пересоздания верните обычную production-конфигурацию тестового проекта:

```sh
docker compose -p insource-auth-test --env-file .test-runtime/stage2.env -f docker-compose.yml -f docker-compose.production.yml up -d --wait --wait-timeout 150
node --env-file=.test-runtime/stage2.env scripts/verify-backend-recreation.mjs
node --env-file=.test-runtime/stage2.env scripts/verify-compose.mjs --project insource-auth-test --production --persistence
npm run verify:chat -- --restored
```

Основной запуск:

```sh
docker compose -p insource-nginx-verify -f docker-compose.yml -f docker-compose.production.yml up --build -d --wait --wait-timeout 180
```

Ручная проверка выполняется на тестовом http://localhost:8082 после verify:chat: адреса пользователей/организации находятся в приватном stage5-browser-fixture.json, синтетический пароль — в тестовом скрипте. В отдельных browser contexts войти клиентом/сотрудником, открыть свой тикет, отправить текст/файл, проверить получение/скачивание/offline. Поддержка использует аудируемый platformReason и кнопку присоединения после запроса стороны. Эти fixtures отсутствуют в основной БД; публичного обхода регистрации/оплаты нет.

## Известные границы

Полноценные уведомления, отдельные обращения поддержки, редактирование/удаление сообщений, квоты организаций, malware scanner и облачный lifecycle не добавлены. CLEAN означает проверенный разрешённый тип содержимого. События остаются best-effort; recovery читает MySQL. Несколько HTTP/WS-процессов потребуют Redis adapter/согласованного транспорта подсказок; бизнес-контракты и история от него не зависят. Для локального storage выбран общий lock file-коммита/GC; это не решение для высоконагруженного облачного хранилища. Публичный TLS, внешний SMTP/S3 и нагрузочный benchmark не заявляются проверенными. Этап 6 не реализован.

Приватные доказательства в .test-runtime: stage5-build.log, stage5-types.log, stage5-lint.log, stage5-format-check.log, stage5-unit.log, stage5-identity.log, stage5-chat-tests.log, stage5-baseline.log, stage5-browser.log, stage5-nginx-tickets.log, stage5-nginx-chat.log, stage5-restored.log, stage5-dns-regression.log, stage5-infrastructure.log, stage5-main-compose.log, stage5-main-infrastructure.log, stage5-main-data-verification.log, stage5-runtime-logs-check.log, stage5-secret-scan.log, stage5-audit.json и desktop/mobile screenshots. Отчёты предыдущих этапов сохраняются как исторические.
