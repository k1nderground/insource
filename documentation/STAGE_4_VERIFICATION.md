# Проверка этапа 4 — 22–23 ноября 2026

Статус: этап 4 завершён. Автоматизированные, сквозные, браузерные и инфраструктурные проверки пройдены. Основной локальный стенд обновлён и работает. Этап 5 не начат.

## Реализация и утверждённые правила

Реализованы создание и списки тикетов, карточка, категории/приоритеты/информационные дедлайны, принятие и назначения, передачи/отказы, подтверждение/возврат в работу, ручное закрытие директора, повторное открытие, перенос в другую организацию и история.

Минимальные статусы: NEW, IN_PROGRESS, AWAITING_CONFIRMATION, CLOSED. Матрица переходов, правила редактирования и повторного открытия явно согласованы пользователем и описаны в [TICKETS.md](TICKETS.md). Общий тикет ожидает **бессрочно** до принятия либо явной отмены клиента. Нет таймера, продления, возрастного ограничения принятия, автоматического закрытия из-за молчания или просрочки. Директор сам оценивает достаточность ожидания клиента и закрывает с обязательной причиной.

## Модули и MySQL

- tickets: API, lifecycle, visibility policy, репозиторий тикетов/пользовательской истории, post-commit события.
- assignments: один активный исполнитель и сохраняемая история назначений.
- organizations/employees/clients/categories/users/audit: точечные публичные интерфейсы; бизнес-модули не выполняют SQL над внутренними таблицами соседей.
- shared: схемы/DTO, четыре статуса, четыре приоритета, capability flags и события.
- frontend: TicketsPage, TicketCreatePage, TicketPage, ссылки из профиля/организации, настройка приёма общих тикетов.

Использована подготовленная `0004_ticket_concurrency.sql`: version и индекс tickets; generated active_ticket_id и unique index ticket_assignments. Новых бизнес-таблиц нет. Переиспользованы tickets, ticket_organization_visibility, ticket_assignments, ticket_status_history, parent_ticket_id и ticket_categories. Старые миграции не изменены. Исходная insource_schema.sql сохранена: SHA-256 `6c5ee250e7b8d64f6d827ac5f75a422f3d2d292503835c2b796867e06c0faa16`.

## API и права

Семь маршрутов:

- GET/POST `/api/v1/tickets/`.
- GET/PATCH `/api/v1/tickets/:id`.
- GET `/api/v1/tickets/:id/history`.
- GET `/api/v1/tickets/:id/employees`.
- POST `/api/v1/tickets/:id/actions/:action`.

Десять действий: accept, assign, transfer, decline, complete, confirm, reject, close, reopen, move. Пагинация/фильтры/сортировка и JSON-контракты приведены в [TICKETS.md](TICKETS.md#api).

CLIENT ограничен своими тикетами и CONNECTED связями. EMPLOYEE читает доступные тикеты своей организации, работает только с назначенными ему. DIRECTOR управляет исполнителями, приоритетом/категорией и завершением ожидания подтверждения. SUPPORT/ADMIN имеют отдельное системное чтение с причиной и аудитом; оно не предоставляет tenant-права изменения. BLOCKED — чтение; деактивированный сотрудник теряет membership. Архивные тикеты скрываются от клиента и сохраняются в истории директора.

Все мутации используют backend RBAC, cookies, CSRF/Origin, строгие shared-схемы, транзакционные проверки состояния/принадлежности и version. Защищённые status/organization_id/role/assignee нельзя записать произвольным PATCH.

## Атомарность и общие тикеты

Приём общего тикета блокирует строку, фиксирует единственную организацию и назначение, переводит visibility остальных в LOST и записывает историю/аудит одной транзакцией. Unique ACTIVE assignment служит дополнительной гарантией. Точный повтор принятия тем же сотрудником не создаёт дубликатов. Deadlock повторяется ограниченно, stale version получает 409.

Ожидающий общий тикет видят только разрешённые организации с актуальной CONNECTED связью и включённым приёмом. Контакты и история до принятия не выдаются. Проигравшие организации после принятия не получают даже карточку или историю. Новое подключение организации добавляет видимость ожидающих заявок через публичный hook clients в общем composition root, включая вызовы без HTTP-приложения. Отключение приёма не затрагивает уже принятые заявки.

Проверен даже искусственно состаренный общий тикет с прошлым legacy common_wait_until: он доступен и принимается без продления. Наличие legacy-поля не включает таймер.

## Автоматизированные проверки

| Набор                                               | Пройдено |
| --------------------------------------------------- | -------: |
| Unit/HTTP, включая контракты и sync/async события   |       20 |
| Авторизация этапа 2                                 |       23 |
| Организации этапа 3                                 |       27 |
| Хранение/миграция тикетов                           |        3 |
| Функциональные/конкурентные тикеты                  |       47 |
| Базовая инфраструктура MySQL/Redis/BullMQ/WebSocket |        3 |
| Всего уникальных автоматизированных тестов          |      123 |

Все integration-наборы выполнялись на выделенной локальной `insource_identity_test` с Docker MySQL 8.4/Redis 7.4, а почтовые проверки — с Worker/Mailpit. В функциональном in-process наборе HTTP limit повышен только в локальном объекте тестовой конфигурации для изоляции бизнес-сценариев; Docker/production limits не менялись и фактически срабатывали в E2E.

Покрыты все заявленные сценарии: создание/валидация/IDOR/CSRF, обычное и конкурентное принятие, назначения/передачи/отказы, проверки роли/статуса кандидата, допустимые/запрещённые действия, подтверждение/отклонение результата, директорское завершение без таймера, закрытие/открытие, дедлайны, категории, скрытые контакты, общие тикеты/конкурентный победитель/отмена, новая связь клиента, история после деактивации и смены имени, BLOCKED/ARCHIVED, support/admin, пагинация/сортировка/экранирование поиска, rollback и наблюдение commit другим соединением.

Build shared/backend/frontend, TypeScript strict, ESLint, Prettier и git diff --check прошли. npm audit --omit=dev — 0 уязвимостей на момент проверки. Реальные env-секреты отсутствуют в versionable файлах; env/backup/fixtures исключены из Git.

## Сквозные и браузерные проверки

`npm run verify:tickets` прошёл через настоящий Nginx: доверенный in-process fixture provider только для *_test БД → SMTP-активация директоров/сотрудников и клиента → создание → скрытие контактов → конкурентный приём организациями → выполнение/отклонение/подтверждение/открытие → директорское назначение/завершение → передача сотрудником → перенос → история/дедлайн/пагинация/отмена → SPA → logout. Скрипт проверяет отсутствие известных тестовых секретов в логах и соблюдает Retry-After при реальном 429.

Повторные `npm run verify:organizations` и `npm run verify:identity` после исправления Nginx также прошли: процессы этапов 2–3 работают через обновлённый reverse proxy.

В реальном браузере выполнен полный пользовательский путь: CLIENT создал тикет, EMPLOYEE принял и отметил выполнение, CLIENT подтвердил CLOSED; история отобразила все действия. Сессии завершены через UI. На 375 px и 1280 px проверена карточка; document scrollWidth совпадает с viewport, горизонтального переполнения нет. Снимки `.test-runtime/stage4-ticket-mobile.jpg` и `stage4-ticket-desktop.jpg` содержат только синтетические данные.

## Docker, Nginx и основной стенд

Фактически проверен production-вариант Compose, а не только синтаксис. MySQL, Redis, backend, Nginx/frontend и Mailpit имеют статус healthy; отдельный Worker работает и выполняет тестовые задания. Одноразовый migrate завершён с кодом 0. MySQL/Redis/backend не публикуют host-порты. Проверены SPA fallback, скомпилированные assets, HTTP security headers, Host/X-Forwarded-Proto и замена недоверенного клиентского IP, API readiness с MySQL/Redis, WebSocket ping/pong, BullMQ с повторной попыткой и приватный FileStorage upload/download/exists/delete.

`verify-backend-recreation.mjs` принудительно занял прежний IP временным тестовым контейнером: backend получил другой IP, Nginx не пересоздавался и восстановил API. `verify-compose.mjs --production --persistence` подтвердил сохранение собственных маркеров MySQL/Redis AOF/файлового volume после пересоздания всех сервисов; удалены только эти маркеры. Все шесть сервисов остановились с кодом 0, без OOM; затем повторно запущены и проверены. Volumes и пользовательские данные не удалялись.

Основной локальный проект `insource-nginx-verify` обновлён теми же проверенными production-образами. До обновления сохранена приватная SQL-копия. Все четыре миграции имеют статус applied, checksum 0004 совпадает с файлом. Количество записей users/sessions/organizations/employees/clients/tickets/assignments/history/platform_settings совпало до и после обновления. Синтетические аккаунты и организации создавались только в отдельной тестовой БД. Основной Nginx обслуживает `/tickets` и `/tickets/new`; API без авторизации возвращает 401.

## Найдено и исправлено

- Ошибка количества параметров INSERT истории обнаружена тестами создания и исправлена; связанных полусозданных тикетов не осталось благодаря rollback.
- Выбранный исполнитель проверяется и блокируется по актуальной роли, статусу, подтверждённой почте и принадлежности, а не только по строке места сотрудника.
- Гонка списка с принятием общей заявки больше не возвращает ложный 404 списка: выполняется ограниченное повторное чтение.
- Sync/async ошибки подписчиков изолированы после commit; другие подписчики продолжают получать событие.
- Неактивная текущая категория не мешает изменению приоритета, сохраняет отображение; неизменившиеся поля не создают фиктивную историю/версию.
- В истории назначений и категорий сохраняются понятные имена; интерфейс показывает изменения, а не внутренние ID.
- Синхронизация видимости перенесена в общий composition root, чтобы работать и при фоновых вызовах без buildApp; добавлен отдельный интеграционный тест.
- При пересоздании только backend выявлен устаревший IP в Nginx и 502. Включён динамический Docker DNS upstream resolve; frontend healthcheck теперь проверяет API. Добавлен regression-тест принудительной смены IP без перезапуска Nginx.
- Длинный E2E достиг штатного 429; скрипт уважает Retry-After. Security limits не ослаблены.

## Воспроизведение

Существующий приватный `.test-runtime/stage2.env` не перезаписывать. При первом запуске отдельного стенда используется `npm run setup:identity-test` согласно DEVELOPMENT.md.

```sh
docker compose -p insource-auth-test --env-file .test-runtime/stage2.env -f docker-compose.yml -f docker-compose.production.yml -f infrastructure/docker/compose.identity-test.yml up --build -d --wait --wait-timeout 180
IDENTITY_TEST_ENV=.test-runtime/stage2.env npm run test:tickets
IDENTITY_TEST_ENV=.test-runtime/stage2.env npm run test:identity
npm test
npm run build
npm run verify:tickets
npm run verify:organizations
npm run verify:identity
```

Для длинных независимых E2E-наборов используйте отдельные окна лимитера/перезапуск backend тестового проекта либо дождитесь Retry-After; Redis/HTTP ограничения не отключать. Для общего инфраструктурного теста верните конфигурацию без host DB port override:

```sh
docker compose -p insource-auth-test --env-file .test-runtime/stage2.env -f docker-compose.yml -f docker-compose.production.yml up -d --wait
node --env-file=.test-runtime/stage2.env scripts/verify-compose.mjs --project insource-auth-test --production --persistence
```

Не применять down -v, DROP/TRUNCATE/FLUSHDB или очистку чужих записей. Скрипты оставляют только синтетические fixtures в выделенном окружении. Основной проект запускается командой:

```sh
docker compose -p insource-nginx-verify -f docker-compose.yml -f docker-compose.production.yml up --build -d --wait --wait-timeout 180
```

Приложение http://localhost:8080/tickets, локальная почта http://localhost:8025. Тестовые аккаунты из приватного stage4-browser-fixture.json относятся только к отдельному стенду http://localhost:8082; тестовый пароль находится в тестовом скрипте. Для ручной проверки поднимите этот стенд и выполните verify:tickets. Эти аккаунты отсутствуют в основной БД. Рабочие организации создаются только после доверенного подтверждения оплаты, публичного обхода нет.

По завершении проверок отдельный проект `insource-auth-test` остановлен; его контейнеры и volumes сохранены. Основной `insource-nginx-verify` оставлен работающим.

## Границы этапа

Чат/файлы/полноценные уведомления/рейтинги не реализованы. События пока in-process best-effort, а не гарантированный межпроцессный outbox. Архивирование и другие системные массовые операции подключаются на своих этапах. Платёжный адаптер/тарифы остаются закрытой зависимостью этапов 7–8. Проверен локальный Docker/Nginx/Mailpit; внешний SMTP, публичный TLS deployment и нагрузочный benchmark не заявляются проверенными.

Локальные артефакты в игнорируемой `.test-runtime/`: stage4-build.log, stage4-unit.log, stage4-identity-tests.log, stage4-tickets-tests.log, stage4-baseline-tests.log, stage4-nginx-tickets-release.log, stage4-nginx-organizations.log, stage4-nginx-identity.log, stage4-backend-recreation.log, stage4-infrastructure.log, stage4-main-infrastructure.log, stage4-main-data-verification.log, stage4-compose-release.log, stage4-types.log, stage4-lint.log, stage4-format-check.log, два screenshot. Отчёты предыдущих этапов остаются историческими.
