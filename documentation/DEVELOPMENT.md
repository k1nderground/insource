# Разработка

Используйте Node 22.13+ и npm ci. Lockfile фиксирует проверенную комбинацию зависимостей. TypeScript strict, ESLint и Prettier обязательны; секреты и файлы пользователей не коммитить. Логи — только безопасные метаданные, не raw error SQL/payload.

Работайте небольшими изменениями в ветках codex/<task> или принятом командой соглашении, не коммитьте чужие изменения. Перед PR: npm run typecheck, npm run lint, npm run format:check, npm test, npm run build. Для инфраструктурных изменений дополнительно npm run test:integration на отдельной БД и smoke через отдельный Worker.

## Добавление модуля

Создайте публичный index.ts с BackendModule и добавьте его в явный реестр. Контроллеры получают валидированный input и вызывают service; repository скрывает SQL и принимает TenantContext. Соседние модули не импортируют внутренние файлы и не читают таблицы друг друга. Публичные интерфейсы передаются через composition root. Новые events имеют версию и общий тип, без секретов и избыточных персональных данных.

Организацию из route/header проверять через MembershipAccess после реальной аутентификации. Platform roles не обходят проверки автоматически. Кросс-tenant сценарии тестировать отдельно: чтение, изменение, удаление, JOIN и вложения общих тикетов.

## Миграции

0001_existing_schema применяется из корневого insource_schema.sql. Не редактируйте baseline после применения. Следующие файлы: backend/migrations/0002_description.sql и далее в лексикографическом порядке. Поддерживаются простые SQL statements без DELIMITER, процедур и semicolon внутри строк/комментариев. Нет автоматического down: новые forward-only исправления, backup перед DDL. Используйте отдельного migration user с DDL-правами в production, runtime user — с DML-правами.

`npm run migrate` берёт lock и записывает checksum/status. При running/changed checksum остановитесь и изучите состояние, не удаляйте историю для принудительного продолжения. Непустую legacy БД автоматически не принимаем: сравнить схему и данные, сделать backup, затем отдельная согласованная процедура baseline. Нельзя выполнять baseline на рабочей БД ради проверки.

## Тестирование

`npm test` не требует сервисов. `npm run test:integration` требует доступных MySQL/Redis из `.env`, применяет исходную схему и проверяет реальный rollback, повтор миграции, retry и failure очереди, HTTP readiness и WebSocket. Выделите отдельную тестовую БД/Redis database. Тесты не пропускаются молча при недоступности инфраструктуры.

`npm run dev:worker` в отдельном терминале, затем `npm run queue:test` проверяют самостоятельный Worker, включая искусственную первую неудачную попытку. Не выставляйте endpoint добавления тестовых задач в публичный API.

## Конфигурация

Все команды runtime backend читают корневой `.env`, Docker использует env_file. STORAGE_ROOT относителен рабочей директории backend; integration file-тест использует системную временную директорию. Меняйте APP_SECRET и AUTH_TOKEN_SECRET независимо. APP_SECRET защищает CSRF и приватность Redis keys; AUTH_TOKEN_SECRET используется для зашифрованного почтового outbox. Не меняйте его без обработки недоставленных сообщений. Никакие значения VITE_* не считаются секретными.

При изменении WS_PATH синхронно обновите location Nginx и настройки Socket.IO-клиента. Для паролей Redis используйте hex (как setup-env) или percent encoding в REDIS_URL.

## Проверка контейнеров

См. [DOCKER.md](DOCKER.md). После запуска dev-стека: `npm run verify:compose`. Для собранного приложения с Nginx: `npm run verify:compose -- --production`. Флаг `--project <name>` выбирает независимый Compose-проект. Флаг `--persistence` пересоздаёт его контейнеры, проверяет UUID-маркеры в volumes и остановку/запуск; не запускайте его против чужого проекта. Volumes не удаляются, существующие данные не очищаются.

## Этап 2: воспроизводимые тесты

Подробная модель и политика: [AUTHENTICATION.md](AUTHENTICATION.md). Не меняйте согласованные сроки/политику BLOCKED/сессий без отдельного решения. Старый insource_schema.sql и migration 0001 неизменяемы. Migration 0002 добавляет purpose и lease поля, не удаляя данные.

```sh
npm run setup:identity-test
docker compose -p insource-auth-test --env-file .test-runtime/stage2.env -f docker-compose.yml -f docker-compose.production.yml -f infrastructure/docker/compose.identity-test.yml up --build -d --wait --wait-timeout 180
IDENTITY_TEST_ENV=.test-runtime/stage2.env npm run test:identity
npm run verify:identity
```

Генератор отказывается перезаписывать существующий env. Сохраните его для повторного запуска volumes: новые пароли в env не меняют пользователей существующей БД. Runner требует *_test БД и localhost SMTP. Данные fixtures имеют уникальные email@identity.test, тесты не делают DROP/TRUNCATE/FLUSHDB и не удаляют чужие записи. Времена истечения/lockout изменяются только у собственных UUID fixtures. Некоторые проверки оставляют test-only аккаунты для повторной диагностики; это отдельные volumes, не рабочая БД.

Тестовый override публикует MySQL/Redis только на loopback для host Vitest. После тестов верните обычную production-конфигурацию (прежние volumes сохраняются):

```sh
docker compose -p insource-auth-test --env-file .test-runtime/stage2.env -f docker-compose.yml -f docker-compose.production.yml up -d --wait --wait-timeout 150
node --env-file=.test-runtime/stage2.env scripts/verify-compose.mjs --project insource-auth-test --production --persistence
```

Настоящий Nginx E2E проверяет Secure/HttpOnly/SameSite cookies, CSRF, правильный client IP, профиль, подтверждение нового email через Mailpit, reset/reuse, смену пароля, logout и отсутствие секретов в логах. Браузерные credentials в тестах — только синтетические и не должны использоваться для реальных аккаунтов.

Тестовый сервис слушает 8082, Mailpit 8026; обычный локальный стек — 8080/8025. При параллельных окружениях на одном hostname используйте разные AUTH_COOKIE_NAME и отдельные env/volumes, поскольку браузерные cookies не изолируются по TCP-порту. AUTH_APP_URL и CORS_ORIGINS должны соответствовать реальному frontend адресу. Не используйте _.domain или trustProxy=_ для упрощения.

## Этап 3

Правила, 22 API, миграция и воспроизводимые тесты: [ORGANIZATIONS.md](ORGANIZATIONS.md). `IDENTITY_TEST_ENV=.test-runtime/stage2.env npm run test:organizations` запускает только организации; `npm run test:identity` с тем же env запускает оба набора этапов 2–3. `npm run verify:organizations` требует предварительной сборки и запущенного изолированного Docker-стека с Worker/Mailpit; использует реальный Nginx и SMTP. Поле employee_limit нельзя назначать из frontend; платёжный provider отсутствует в обычном server runtime.

## Этап 4: тикеты

Утверждённые бизнес-правила и API: [TICKETS.md](TICKETS.md). `IDENTITY_TEST_ENV=.test-runtime/stage2.env npm run test:tickets` проверяет жизненный цикл, права, конкуренцию и хранение. `npm run test:identity` с тем же env включает все наборы этапов 2–4. `npm run verify:tickets` требует `npm run build` и изолированный Docker-стек с Nginx/Worker/Mailpit и test port override; скрипт отказывается работать вне локальной *_test БД, создаёт только синтетические fixtures. Не включайте PaymentConfirmationProvider тестов в обычный server runtime. Общий тикет не имеет TTL, не добавляйте автоматическое продление/отмену.

## Этап 5: чат и файлы

`IDENTITY_TEST_ENV=.test-runtime/stage2.env npm run test:chat` — изолированные функциональные/конкурентные проверки. `npm run verify:tickets` создаёт свежие синтетические SMTP fixtures; затем `npm run verify:chat -- --persistence` проверяет настоящий Nginx, авторизованный WebSocket и файлы после пересоздания backend/Worker. `npm run test:chat:browser` использует эти fixtures и отдельные headless Chrome contexts, без записи auth trace. По умолчанию нужен установленный Chrome; для bundled Chromium используйте `npx playwright install chromium` и `PLAYWRIGHT_CHANNEL=chromium npm run test:chat:browser`. Все артефакты — в игнорируемой .test-runtime. Основную БД и volumes не очищать. Участие поддержки и файловые правила: [CHAT_AND_FILES.md](CHAT_AND_FILES.md).

## Этап 6: уведомления

После запуска изолированного Compose с test port override: `npm run setup:notification-test` создаёт отдельную insource_notifications_test, не очищая прежние БД. `IDENTITY_TEST_ENV=.test-runtime/stage2.env npm run test:notifications` проверяет outbox/получателей/сбои в этой БД, чтобы обычный Worker стенда не гонялся с fault injection. Полный test:identity включает этот набор; setup требуется заранее. Имена очередей и Pub/Sub разделены по database. `npm run verify:notifications` требует fixtures от verify:chat и проверяет настоящий Nginx, включая остановку/возврат Worker только проекта insource-auth-test. `npm run test:notifications:browser` использует сохранённые синтетические fixtures. test:chat:browser остаётся отдельной регрессией. Основной стенд для тестов не используется.

Операторский replay DEAD: `npm run notifications:retry -- --id UUID --reason текст` с корректным доступом к БД либо exec dist/notifications-retry.js в своём backend-контейнере. Причина обязательна; публичного endpoint нет. Перед повтором исследовать статус/attempts/last_error_code, исправить причину. Не удалять outbox/notification rows, failed jobs или volumes вручную для прохождения тестов.

`npm run verify:notifications -- --crash` проверяет SIGKILL Worker и последующую доставку; после пересоздания всего тестового Compose используйте `npm run verify:notifications -- --restored` для проверки сохранённого UUID уведомления без открытых портов MySQL/Redis. Эти режимы допускаются только на изолированном *_test стенде.

## Этап 7: тарифы и подписки

Модель и согласованные правила: [BILLING.md](BILLING.md). Миграции 0008 и 0009 добавляются после 0007, не изменяя прежние. Коммерческие планы не seed-ятся; администратор создаёт их в /billing/admin после безопасного bootstrap. Не выдавайте старым организациям выдуманную подписку. Нет публичной оплаты/продления/административной смены тарифа.

После подъёма изолированного Compose с test port override выполните обе подготовки перед полным identity-набором:

```sh
npm run setup:notification-test
npm run setup:subscription-test
IDENTITY_TEST_ENV=.test-runtime/stage2.env npm run test:identity
# Либо только новый модуль:
IDENTITY_TEST_ENV=.test-runtime/stage2.env npm run test:subscriptions
```

insource_subscriptions_test отделена от insource_identity_test и insource_notifications_test. Синтетические тарифы в scripts/test-billing-fixtures.mjs допускают только *_test, не импортируются приложением. Нельзя добавлять test bypass в рабочую policy. Изменённый тест реактивации свободного места отражает утверждённую на этапе 7 политику активного лимита.

Настоящие сквозные проверки выполняются последовательно: verify:tickets → verify:chat → verify:notifications, затем браузерные chat/notifications; verify:subscriptions создаёт отдельные синтетические аккаунты/планы через реальные API, внутренний trusted provider и Mailpit. Он оставляет тестовую GLOBAL паузу для проверки сохранности. После него `npm run test:subscriptions:browser`; затем private Compose/DNS/persistence и `npm run verify:subscriptions -- --restored` проверяют сохранённую подписку/версии/периоды/уведомление/паузу и возобновляют отсчёт. Повторный restored не добавляет время. Не запускать такие сценарии против основного проекта. Безопасные команды/результаты: [STAGE_7_VERIFICATION.md](STAGE_7_VERIFICATION.md).

HTTP/Nginx security limits остаются включёнными. Скрипты учитывают Retry-After; между независимыми браузерными наборами можно перезапустить только тестовый backend для нового окна лимитера. Это не заменяет проверку ответов или отключение ограничений.

## Административная панель и сквозной платёжный тест

Проверки используют исключительно локальное изолированное окружение, заведённое по инструкции identity. Сквозная оплата запускает отдельные Fastify и Vite на loopback, подменяет только HTTP-транспорт банка и проверяет письмо в Mailpit.

```bash
IDENTITY_TEST_ENV=.test-runtime/stage2.env npm run test:identity
IDENTITY_TEST_ENV=.test-runtime/stage2.env ADMIN_BROWSER_URL=http://localhost:8082 npx vitest run --config vitest.identity.config.ts backend/src/administration.identity-test.ts
IDENTITY_TEST_ENV=.test-runtime/stage2.env PAYMENT_BROWSER_TEST=1 npx vitest run --config vitest.identity.config.ts backend/src/payments.identity-test.ts
```

Браузерные проверки требуют Chrome и запущенный тестовый Compose с опубликованными портами MySQL, Redis, Mailpit и Nginx. Для платёжной проверки порт 5189 должен быть свободен.
