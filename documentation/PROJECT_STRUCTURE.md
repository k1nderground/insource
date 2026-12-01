# Структура проекта

```text
frontend/src/
  api/             Централизованный клиент и ошибки
  components/      Переиспользуемые компоненты
  pages/           Маршруты SPA
  features/auth/   Будущая авторизация (только тип состояния)
backend/
  migrations/      Следующие SQL-миграции
  src/
    app.ts         Сборка HTTP приложения без listen
    server.ts      HTTP + WebSocket entrypoint
    worker.ts      Отдельный Worker entrypoint
    config.ts      Проверка окружения
    database/      Pool, транзакции, мигратор
    tenancy/       Проверяемый контекст организации
    jobs/          Очередь, обработчик smoke, CLI
    storage/       FileStorage и локальный адаптер
    modules/       Реестр, контракты и модули
shared/src/        Типы REST/WebSocket, Zod-схемы, константы
infrastructure/    Dockerfiles и Nginx
scripts/           Подготовка окружения и реальные Compose smoke-тесты
documentation/     Архитектура, API, разработка, решения, проверки
insource_schema.sql Исходная бизнес-схема (сохранена)
```

Модули: auth — идентификация; users — аккаунты; organizations — организации; employees — сотрудники; clients — клиенты; tickets — тикеты и policy общего доступа; assignments — назначения; categories — категории; chat — сообщения; attachments — метаданные файлов и доступ; notifications — уведомления; tariffs — версии тарифов; subscriptions — подписки; payments — платежи; administration — управление платформой; support — поддержка платформы; exports — экспорт; ratings — репутация; audit — аудит. На этапе 1 содержат только публичный entrypoint, без реализации функций.

Код бизнес-модуля располагается внутри его директории. Создавайте controller/service/repository/schema только при реальной потребности. Общие контракты без Node.js/React зависимостей — shared. Инфраструктурные адаптеры не должны импортировать бизнес-контроллеры. Все обращения между модулями — через публичный index.ts, контракт или событие. Не создавать пустые слои ради структуры.

Исходный Vite template перенесён в frontend, графические assets сохранены; демонстрационная страница заменена минимальным статусом InSource. Root package.json стал workspace orchestrator.

Каталоги данных `/backend/storage/` и `/storage/` игнорируются Git и Docker. `backend/src/storage/` содержит исходный адаптер: исключать его из Git/build context нельзя.

Этап 2 добавляет shared/src/identity.ts, frontend/features/auth и auth/profile страницы, backend/security, backend/mail, auth/users services/repositories/routes, bootstrap-admin.ts, migration 0002, identity integration suite и scripts/{setup-identity-test-env,verify-identity}.mjs. Секреты и данные тестового стенда остаются в игнорируемой .test-runtime.

## Реализация этапа 3

`shared/src/organizations.ts` — схемы/DTO. `backend/src/modules/{organizations,employees,clients,categories}` — публичные сервисы, маршруты и работа с принадлежащими модулю таблицами. `backend/src/organization-runtime.ts` — связывание публичных контрактов. `backend/migrations/0003_organizations.sql` — новые forward-only изменения. `frontend/src/pages/{OrganizationsPage,OrganizationPage,ClientRegistrationPage}.tsx` — кабинеты/выбор организации/регистрация. `scripts/verify-organizations.mjs` — только изолированный Nginx/SMTP E2E.

## Реализация тикетов

`shared/src/tickets.ts` — схемы, DTO, статусы/приоритеты/capabilities. `backend/src/modules/tickets/{routes,service,repository,events}.ts` — API, lifecycle, visibility/history, post-commit события; `backend/src/modules/assignments/service.ts` — назначения. `frontend/src/pages/{TicketsPage,TicketCreatePage,TicketPage}.tsx` — списки/создание/карточка. `backend/src/tickets.identity-test.ts`, `ticket-storage.identity-test.ts` и `scripts/verify-tickets.mjs` — изолированные проверки.

Этап 5: backend/src/modules/chat — история/идемпотентность/участие поддержки; modules/attachments — приватные metadata/storage/reconciliation; backend/src/chat-realtime.ts — композиция Socket.IO с публичными контрактами; shared/src/chat.ts — DTO/схемы/лимиты; frontend/src/components/TicketChat.tsx — переписка внутри карточки; scripts/verify-chat.mjs и scripts/e2e/chat.spec.mjs — реальные Nginx/Chrome проверки.

Этап 6: modules/notifications — outbox contract, recipient policy, delivery/service/routes; notification-worker.ts — durable DB dispatcher/BullMQ; notification-realtime.ts — приватные Redis/Socket.IO hints; notifications-retry.ts — внутренний audited recovery CLI. shared/src/notifications.ts задаёт контракты; frontend/features/notifications и NotificationsPage — личный центр. Новая миграция: 0007_notifications_outbox.sql.

## Этап 7

backend/src/modules/tariffs — каталог, immutable versions, состояния, будущие изменения, routes; backend/src/modules/subscriptions — lifecycle, календарный расчёт, доступ, receipts, pause/capabilities/admin, routes. backend/src/subscription-worker.ts — ограниченная BullMQ reconciliation. shared/src/billing.ts — единые схемы/DTO. Frontend TariffsPage/SubscriptionPage/BillingAdminPage и BillingHistory используют текущие auth/API/layout. Новые миграции 0008/0009, subscription identity-тесты, изолированные fixture helpers и browser/Nginx сценарии описаны в [STAGE_7_VERIFICATION.md](STAGE_7_VERIFICATION.md).
