# Архитектура

InSource — модульный монолит с REST API `/api/v1`. SPA → Vite proxy (dev) / Nginx (production) → Fastify. HTTP-процесс обслуживает также Socket.IO. Worker запускается независимо, использует тот же backend-код и BullMQ. Отдельных бизнес-микросервисов нет.

## Модули и взаимодействие

Каждый модуль экспортирует публичный контракт из `index.ts`. Явный реестр `backend/src/modules/index.ts` регистрирует модули с префиксом. Auth/users, организации, тикеты, чат и вложения предоставляют реализованные маршруты; модули следующих этапов остаются инфраструктурными границами. По мере появления кода добавляются `controllers/`, `services/`, `repositories/`, `schemas/` и публичные интерфейсы. Зависимости передаются через composition root, а не через глобальные singleton бизнес-сервисы.

Другой модуль импортирует только публичный index. ESLint запрещает относительный импорт во внутренние реализации соседей. Кросс-модульный SQL и динамические обходы проверяются также при code review. In-process EventEmitter передаётся через ModuleContext: будущие события имеют имена `module.event.v1` и типизированные payload с tenant и actor. Это best effort события в одном процессе. Для гарантированной доставки между HTTP/Worker потребуется transactional outbox; Redis Pub/Sub не заменяет outbox.

## Multi-Tenant

Shared schema, shared database. Строки организации фильтруются по organization_id, контекст создаётся `resolveTenant` после проверки аутентифицированного Principal и MembershipAccess на сервере. Auth/users реализованы на этапе 2. Membership policies организаций реализованы на этапе 3; текущий контекст требует явного MembershipAccess и не выводится из client headers. Нельзя получать Principal из headers клиента или считать organization_id доказательством доступа.

Методы tenant-репозиториев обязательно принимают TenantContext и получают ID через tenantId; контекст помечен закрытым Symbol и выдаётся только после проверки. Запросы чтения/изменения/удаления используют `WHERE organization_id = ? AND id = ?`, включая soft-deleted записи и JOIN. Не использовать неограниченные репозитории и raw pool из бизнес-контроллеров. MySQL не обеспечивает row-level security автоматически: helper не заменяет фильтрацию SQL и тесты доступа. UserRepository и AuthRepository владеют своими таблицами; будущие tenant repositories обязаны принимать TenantContext.

Платформенные роли не получают автоматического tenant bypass. Системное чтение использует отдельный привилегированный интерфейс с причиной и аудитом. Общие тикеты получают отдельную policy поверх существующей ticket_organization_visibility; наследуемые сообщения и вложения проверяются через родительский тикет и его policy. Таблицы без собственного organization_id нельзя читать только по ID. Существующая схема содержит FK отдельных сущностей, но они не гарантируют совпадение организации категории/тикета/назначения: проверять в транзакции; возможные составные FK согласовать отдельной миграцией.

## MySQL

Единая фабрика pool mysql2, UTC session на выдаче соединения, utf8mb4, bigint как строки. Прямой pool доступен только инфраструктуре; бизнес-репозитории используют connection/transaction. InnoDB, FK, индексы, history и soft delete сохранены из исходного insource_schema.sql. Исторические записи нельзя каскадно удалять при удалении пользователя. Исходная схема сохранена без изменения; при применении исключаются только CREATE DATABASE/USE, чтобы использовать настроенную БД.

Мигратор с advisory lock, SHA-256 и running/applied marker, история infrastructure_migrations. Повторный запуск не повторяет DDL. Непустая БД без baseline требует ручной сверки. MySQL DDL выполняет implicit commit: общий rollback схемы невозможен. При сбое состояние running требует восстановления из резервной копии/сверки, автоматического продолжения нет.

## Redis, очередь и Worker

Redis: временные данные и BullMQ, AOF, noeviction. У producer ограничены retries и отключена offline queue, у Worker retries=null. Задача system.smoke: валидация payload, 3 попытки, exponential backoff 1s; ограничена история успешных/ошибочных задач. Логируются только job ID, тип и попытка, без содержимого. В production операции должны быть идемпотентными: BullMQ обеспечивает повторную доставку, не exactly once. Общий Redis приемлем на этапе 1; при нагрузке кеш и очередь разделить, чтобы eviction кеша не повредил очередь.

## WebSocket

Socket.IO — протокол поверх WebSocket (обычный raw WebSocket-клиент несовместим). Инициализация отдельно от HTTP-маршрутов; типизированные system и chat события. Реальный сервер требует одноразовый билет действующей сессии, Origin allowlist, ограничивает размер/частоту и повторно проверяет доступ. SocketAccess остаётся инфраструктурным контрактом; chat:subscribe проверяет публичную policy тикета и сервер управляет комнатой. У тестовой инфраструктурной фабрики без SocketAccess остаётся только изолированный system smoke; production server всегда передаёт auth. Redis adapter понадобится при нескольких realtime-процессах. Инициализатор принимает обычный HTTP server: можно вынести realtime entrypoint без переноса бизнес-логики. Многоузловой realtime пока не реализован.

## Файлы

FileStorage: upload/download/delete/exists. LocalFileStorage хранит приватные bytes в directory/volume, генерирует UUID, проверяет размер, MIME allowlist и сигнатуру (или UTF-8 для text/plain), запрещает произвольные пути. Файлы не выдаются статически; upload/download реализованы в scoped chat API с проверкой доступа. Ключ — внутренняя ссылка, не URL. Подменить адаптер на S3 можно через тот же интерфейс, сохранив проверку tenant-политик в attachments. Локальный диск не предназначен для нескольких узлов; перед масштабированием требуется общий object storage. Multipart читает ограниченные потоки до проверки и сохраняет bytes/metadata с компенсацией и Worker reconciliation; подробности в CHAT_AND_FILES.md. Антивирус и квоты остаются дальнейшими решениями. MIME-проверка не равна антивирусу, text/plain всегда отдавать attachment/nosniff.

## Жизненный цикл и безопасность

Старт HTTP требует MySQL/Redis. `/health/live` проверяет процесс, `/health/ready` проверяет зависимости и возвращает 503 при недоступности. SIGINT/SIGTERM отключают Socket.IO, HTTP, Redis и MySQL; Worker дожидается активных задач, общий deadline 15s. CORS allowlist, Helmet, rate limiting, ограничения payload, безопасные ответы ошибок с requestId. Логи не содержат raw body/headers/jobs/config, URL query не логируется. Runtime настройки валидируются до создания подключений. Auth/CSRF/RBAC и tenant policies защищают опубликованные identity/organization/ticket/chat API; бизнес-маршруты последующих этапов отсутствуют.

## Контейнерное развёртывание

Dev Compose публикует listener-порты только на 127.0.0.1 и поддерживает независимые *_PUBLISHED_PORT без изменения внутренних адресов. Production override собирает ESM и SPA, публикует только frontend/Nginx на loopback, убирает source mounts и host-порты MySQL/Redis/backend. Frontend имеет healthcheck для Vite или Nginx соответственно. Nginx задаёт единый набор CSP/Frame/Referrer/nosniff headers; одноимённые upstream headers Helmet скрываются, чтобы избежать дублирования. Host, X-Forwarded-For и X-Forwarded-Proto проверяются изолированным сетевым fixture на том же Nginx-образе.

Реальные smoke-тесты и эксплуатационные команды: [DOCKER.md](DOCKER.md). Named volume file_data доступен backend и Worker; исходный код адаптера находится отдельно, в backend/src/storage и включается в image.

## Identity

Реализация, сессии, RBAC, email/outbox, bootstrap и ограничения: [AUTHENTICATION.md](AUTHENTICATION.md). MySQL — источник истины для user/session; Redis только ограничивает запросы. Отзыв и роль проверяются каждый запрос, без stale authorization cache. Одна бессрочная серверная сессия, HttpOnly/Secure/SameSite cookie, HMAC CSRF + Origin check. BLOCKED остаётся читаемым по решению пользователя.

Локальный SMTP Mailpit — отдельный infrastructure service; Worker использует существующий email_outbox с AES-GCM payload, lease и retry. SMTP и HTTP процессы независимо масштабируются в том же модульном монолите. Nginx имеет собственный фиксированный private IP; только он доверенный proxy для определения клиентского IP. Query strings/Referer исключены из access log, токены идут в fragment/POST body.

## Организации и сотрудники (этап 3)

Модули organizations/employees/categories/clients реализованы; composition root — backend/src/organization-runtime.ts. Подробные границы таблиц, TenantContext, доверенный PaymentConfirmationProvider, лимиты мест, activation hook и уникальные связи клиентов: [ORGANIZATIONS.md](ORGANIZATIONS.md). Организации не создаются из публичного флага оплаты. Системные роли используют отдельный аудируемый путь чтения без tenant bypass.

## Система тикетов

`tickets` владеет tickets/visibility/status_history, `assignments` — историей назначений. Общие тикеты используют отдельную visibility policy поверх server-side membership; после принятия LOST организации теряют доступ. Блокировка строки, version и unique ACTIVE assignment защищают конкуренцию. История/назначение/аудит сохраняются одной транзакцией, события публикуются после commit. Публичные интерфейсы соседних модулей переиспользуются без прямого доступа к их таблицам. Полные правила: [TICKETS.md](TICKETS.md).

## Переписка и файлы — этап 5

Chat использует публичную communicationAccess tickets, attachments — scoped message IDs от chat. Одна transaction фиксирует сообщение/metadata; события после commit — только realtime-подсказки. Keyset catch-up из MySQL и REST-сверка восстанавливают пропуски. Одноразовый Redis-билет авторизует Socket.IO без расширения cookie path. Worker сверяет orphan-файлы под общим advisory lock с file-коммитом. Перенос тикета копирует только клиентские immutable attachment references через публичный callback; исходный чат не раскрывается. Подробности: [CHAT_AND_FILES.md](CHAT_AND_FILES.md).

## Уведомления — этап 6

Согласованные tickets/chat/clients события сохраняются через публичный appendNotificationEvent в исходной бизнес-транзакции. NotificationDelivery определяет получателей через публичные неблокирующие facts API, создаёт notifications и отмечает outbox DELIVERED одним commit. BullMQ/Redis — транспорт пробуждения и private hints, MySQL — источник истины. DB dedup, bounded retry, DEAD и внутренний audited replay описаны в [NOTIFICATIONS.md](NOTIFICATIONS.md). Старые best-effort chat hints остаются; история и почтовый сервис не заменяются.

## Тарифы и подписки этапа 7

tariffs и subscriptions реализованы в тех же публичных module boundaries. OrganizationRuntime связывает их с организациями/сотрудниками; бизнес-модули не читают чужие тарифные таблицы. Публичный каталог, dashboard директора и платформенные операции используют прежние auth/RBAC/CSRF. Условия версионируются; каждый купленный период хранится отдельно. SQL control lock сериализует изменение биллинга, паузы и покупки, unique receipts обеспечивают идемпотентность. Время UTC/календарные периоды, временные grants и текущие ограничения вычисляются на сервере, независимо от своевременности Worker.

Очередь insource-subscriptions-<database> запускает ограниченную reconciliation; контроль предупреждений хранится в MySQL. Подписки/паузы/история не живут только в Redis/процессе. Используется существующий notifications outbox и приватный realtime, почта и сессии не дублируются. Модель, матрица доступа и доверенная граница будущего платёжного адаптера: [BILLING.md](BILLING.md).

## Системное администрирование

`administration` объединяет глобальные списки, статистику и диагностику. Действия делегируются модулям-владельцам. Доступ строится на платформенных ролях, причём Support Staff может просматривать разрешённые данные без финансовых операций. Архивирование, изменение статусов тикетов, заморозка оплаченной подписки, аудит и уведомления согласуются общей транзакцией. Логотип хранится в файловом volume, свойства платформы и версии записей — в `platform_settings`. См. [ADMINISTRATION.md](ADMINISTRATION.md).
