# Проверка этапа 3 — 22 ноября 2026

## Реализовано

Организации, профиль и настройки, случайные отзываемые коды, доверенный внутренний контракт создания после оплаты, директор и свободные места сотрудников, самостоятельная активация сотрудника через email, деактивация/реактивация с контролем лимита, категории и рекомендуемые сотрудники, виртуальный список «Без категории», регистрация клиентов по коду, автоматическое подключение/одобрение директора, несколько организаций клиента и выбор организации в SPA.

Новых REST-маршрутов — 22; контракты приведены в [ORGANIZATIONS.md](ORGANIZATIONS.md#api). Изменены существующие модули organizations/employees/categories/clients и публичные интеграционные интерфейсы auth/users/audit; добавлены composition root, shared DTO/схемы и три frontend-страницы. Архитектура остаётся модульным монолитом.

## Решения пользователя

В интерактивном уточнении подтверждены виртуальный список сотрудников без активных категорий и передача директором ссылки свободного места: сотрудник сам указывает email, подтверждает его письмом и задаёт пароль. Прежние решения этапа 2 — BLOCKED read-only и сессии до выхода/серверного отзыва — сохранены.

## MySQL

Миграция `backend/migrations/0003_organizations.sql`:

- organization_employees.user_id допускает NULL для свободного места; добавлены invitation_hash, invitation_expires_at и unique index.
- organization_provisioning хранит уникальный confirmationId, fingerprint, организацию и подтверждённый employee_limit.
- organization_client_events сохраняет переходы состояний, не дублирует текущую уникальную связь organization_clients.

Исходная схема и старые миграции не изменены. SHA-256 insource_schema.sql: `6c5ee250e7b8d64f6d827ac5f75a422f3d2d292503835c2b796867e06c0faa16`. Миграция проверена на настоящей MySQL 8.4, включая повторный запуск мигратора. Не выполнялись DROP/TRUNCATE, удаление volumes или очистка чужих данных.

## Автоматизированные проверки

| Набор                                               | Пройдено |
| --------------------------------------------------- | -------: |
| Unit/HTTP, включая 3 новых теста контрактов и RBAC  |       16 |
| Identity integration этапа 2                        |       23 |
| Organizations integration этапа 3                   |       27 |
| Базовая инфраструктура MySQL/Redis/BullMQ/WebSocket |        3 |
| Всего уникальных автоматизированных тестов          |       69 |

Интеграционные тесты использовали выделенную `insource_identity_test` на Docker MySQL 8.4/Redis 7.4, с действующими Worker и Mailpit. Тесты не заменяют соединения с БД моками. Тестовый PaymentConfirmationProvider существует только внутри изолированного процесса тестов.

Проверены: concurrent/idempotent provisioning; конфликт payload; rollback при ошибке создания/связывания аккаунта; лимит мест без директора; конкурентный claim; истёкшая/отозванная ссылка; подтверждение почты до membership; деактивация при открытой сессии; отказ реактивации при заполненном лимите; отсутствие дубликатов пользователей/связей; APPROVAL/AUTO; несколько организаций клиента; недействительные/отозванные коды и отключённая регистрация; IDOR организации/сотрудника/категории; строгие поля; CSRF; роли; BLOCKED read-only; отдельное аудируемое platform read; безопасный конфликт уникальности.

TypeScript strict, ESLint, Prettier, сборки shared/backend/frontend и Docker images прошли. `git diff --check` прошёл. `npm audit --omit=dev` — 0 уязвимостей на момент проверки. Приватные значения секретов основного и тестового env отсутствуют в versionable файлах; env, backup и fixtures исключены из Git.

## Сквозные и браузерные проверки

`scripts/verify-organizations.mjs` прошёл через фактический Nginx: внутреннее доверенное создание в *_test БД → SMTP-письмо директора → активация и вход → изменение профиля/настроек → код → claim сотрудника → SMTP activation → проверка роли/деактивации → категории → регистрация/SMTP verification клиента → tenant access/IDOR → SPA routes → logout.

`scripts/verify-identity.mjs` повторно прошёл на новых образах: cookies, CSRF, profile whitelist, trusted proxy IP, SMTP email change, recovery/reuse, password change и logout. В логах не обнаружены проверяемые секреты.

В реальном браузере выполнены вход директора, выбор организации, сохранение названия, фильтр «Без категории» и выход. Сохранён screenshot `.test-runtime/stage3-director.jpg` (319 px по фактической ширине окна, без горизонтального переполнения).

Общий Compose-тест проверяет контейнеры/healthchecks, Nginx syntax, frontend assets, SPA fallback, API/readiness/MySQL/Redis, безопасные заголовки/forwarded IP, WebSocket, Worker retry и FileStorage. Persistence-проверка использует только собственные UUID-маркеры; существующие данные не удаляет.

## Обнаружено и исправлено

- Исходная модель требовала user_id даже у неадресованного места: новая миграция допускает пустое место без фиктивного пользователя/email.
- Provisioning auth/users расширен общим transaction-контрактом: организация, аккаунт, membership и outbox откатываются вместе.
- Claim повторно проверяет актуальный хеш в заблокированной строке места; старая ссылка не проходит после rotation.
- Повторное имя категории возвращает безопасный 409 CONFLICT вместо SQL/500.
- Первый общий SMTP-прогон обнаружил остановленный Worker/накопленный test outbox; инфраструктура запущена, повторные проверки полностью прошли.
- Слишком быстрый E2E-прогон достиг штатного Nginx limiter: добавлен интервал запросов в тест, ограничения приложения не ослаблялись.

## Границы этапа

Реального платёжного адаптера, тарифов/подписок и публичного endpoint создания организации нет. Обычный server runtime закрывает создание без доверенного provider. Snapshot лимита и создание subscriptions подключаются к тарифным/платёжным контрактам на этапах 7–8. Это предусмотренная зависимость этапа 3.

Не реализовывались тикеты, общие тикеты и административная панель. Для будущих общих тикетов сохраняется отдельная visibility policy; tenant isolation не обходится. Полные административные операции, приглашения клиентов по email и отключение клиентов с закрытием тикетов подключаются на соответствующих этапах. Текущий platform read — отдельная аудируемая карточка без записи через director API.

Проверен локальный Docker/Nginx/Mailpit, публичный production с доменом/TLS и внешним SMTP не развёртывался. Доставка почты сохраняет ранее выбранную семантику at-least-once. Первый реальный администратор и реальные организации автоматически не создавались.

## Воспроизведение

Команды подготовки стенда и API: [ORGANIZATIONS.md](ORGANIZATIONS.md), [DEVELOPMENT.md](DEVELOPMENT.md). Основной локальный стек:

```sh
docker compose -p insource-nginx-verify -f docker-compose.yml -f docker-compose.production.yml up --build -d --wait --wait-timeout 180
docker compose -p insource-nginx-verify -f docker-compose.yml -f docker-compose.production.yml ps
```

Приложение http://localhost:8080, организации http://localhost:8080/organizations, Mailpit http://localhost:8025. Реальные организации нельзя создавать фиктивным подтверждением оплаты. Для ручной проверки функциональности используйте только изолированный стенд и `npm run verify:organizations`; синтетические адреса записываются в приватный `.test-runtime/stage3-browser-fixture.json`. Тестовый пароль задан только в тестовом скрипте, не переносите fixtures в рабочую БД.

Локальные артефакты: `stage3-unit.log`, `stage3-identity-tests.log`, `stage3-organizations-tests.log`, `stage3-baseline-tests.log`, `stage3-nginx-organizations.log`, `stage3-nginx-identity.log`, `stage3-infrastructure.log`, `stage3-build.log`, `stage3-lint.log`, `stage3-types.log` в игнорируемой `.test-runtime/`.

## Итоговое состояние

Проверка `verify-compose --production --persistence` завершилась успешно на тестовом стеке: MySQL, Redis AOF и приватные файлы пережили пересоздание контейнеров; очищены только собственные маркеры. mysql/redis/backend/worker/frontend/mailpit завершились с exit=0, после повторного запуска общий smoke test прошёл.

Основной `insource-nginx-verify` обновлён теми же проверенными образами. Повторная реальная проверка Nginx/SPA/API/MySQL/Redis/WebSocket/Worker/FileStorage и forwarded headers прошла. Миграции 0001_existing_schema, 0002_identity_delivery и 0003_organizations имеют статус applied; checksum 0003 совпадает с файлом. Все шесть основных сервисов работают; внутренние сервисы не опубликованы на хосте.

Перед обновлением сохранён приватный backup `.test-runtime/stage3-main-before.sql` с правами 600. До/после обновления: users=0, sessions=0, organizations=0, employees=0, clients=0, platform_settings=8; данные и volumes сохранены. Тестовые аккаунты создавались только в отдельной *_test БД. Отдельный тестовый стек после проверок остановлен; его volumes и env сохранены для воспроизведения.

Этап 3 завершён в описанных границах, включая явно разрешённое отсутствие реальной платёжной интеграции. Этап 4 не начат. Дополнительный артефакт проверки основного стека — `.test-runtime/stage3-main-smoke.log`.
