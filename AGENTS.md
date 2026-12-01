# InSource — постоянные инструкции для Codex

## Источники требований

- Основной источник бизнес-требований: [`ТехническоеЗадание.md`](ТехническоеЗадание.md). Не копируй его в этот файл.
- Архитектура: [`documentation/ARCHITECTURE.md`](documentation/ARCHITECTURE.md), структура: [`documentation/PROJECT_STRUCTURE.md`](documentation/PROJECT_STRUCTURE.md).
- Разработка и миграции: [`documentation/DEVELOPMENT.md`](documentation/DEVELOPMENT.md); решения: [`documentation/DECISIONS.md`](documentation/DECISIONS.md).
- Организации и сотрудники: [`documentation/ORGANIZATIONS.md`](documentation/ORGANIZATIONS.md); проверки этапа 3: [`documentation/STAGE_3_VERIFICATION.md`](documentation/STAGE_3_VERIFICATION.md).
- Тикеты и утверждённые уточнения этапа 4: [`documentation/TICKETS.md`](documentation/TICKETS.md), [`documentation/DECISIONS.md`](documentation/DECISIONS.md); проверки: [`documentation/STAGE_4_VERIFICATION.md`](documentation/STAGE_4_VERIFICATION.md).
- Чат и файлы этапа 5: [documentation/CHAT_AND_FILES.md](documentation/CHAT_AND_FILES.md); результаты: [documentation/STAGE_5_VERIFICATION.md](documentation/STAGE_5_VERIFICATION.md). Сохраняй утверждённые лимиты, права записи и участие поддержки до закрытия тикета.
- Уведомления этапа 6: [documentation/NOTIFICATIONS.md](documentation/NOTIFICATIONS.md); проверки: [documentation/STAGE_6_VERIFICATION.md](documentation/STAGE_6_VERIFICATION.md). Соблюдай минималистичную матрицу, self-exclusion, durable outbox и логическое удаление.
- Тарифы и подписки этапа 7: [documentation/BILLING.md](documentation/BILLING.md); проверки: [documentation/STAGE_7_VERIFICATION.md](documentation/STAGE_7_VERIFICATION.md). Соблюдай исторические версии/периоды, доверенные подтверждения, паузы и ограничения без подписки.
- Авторизация: [`documentation/AUTHENTICATION.md`](documentation/AUTHENTICATION.md); API: [`documentation/API.md`](documentation/API.md).
- Инфраструктура: [`documentation/DOCKER.md`](documentation/DOCKER.md); проверки: [`documentation/VERIFICATION.md`](documentation/VERIFICATION.md), [`documentation/STAGE_2_VERIFICATION.md`](documentation/STAGE_2_VERIFICATION.md).
- При противоречии ТЗ и реализации опиши его в окне уточнения с вариантами ответа через `request_user_input_async` (либо доступный аналог интерактивного запроса). Самостоятельно бизнес-правила не меняй. Соблюдай уже утверждённые решения проекта.
- Стиль интерфейса и адаптивная навигация: [FRONTEND_DESIGN.md](documentation/FRONTEND_DESIGN.md). Используй эту компоновку для новых страниц InSource.

## Архитектура и стек

- Сохраняй модульный монолит; микросервисы не вводи без отдельного указания.
- Стек: React, TypeScript, Vite; Node.js, TypeScript, Fastify REST API; MySQL/InnoDB с миграциями; Redis и BullMQ; Socket.IO; Docker Compose и Nginx.
- Межмодульное взаимодействие веди через публичные контракты `index.ts`, передаваемые интерфейсы и типизированные события. Не импортируй внутренние реализации соседнего модуля и не обращайся к его таблицам/репозиториям напрямую.
- Worker может запускаться отдельно, используя общий backend-код.

## Безопасность, доступ и данные

- Проверяй аутентификацию и полномочия на backend; никогда не доверяй роли или организации из клиентского запроса.
- Соблюдай RBAC и разделяй системную роль и membership организации. Не допускай повышения привилегий через API или массовое присваивание полей.
- Для tenant-данных требуй проверенный сервером `TenantContext`/публичный интерфейс доступа и фильтрацию каждого чтения и изменения по организации, включая JOIN. `organization_id` сам по себе не доказывает право доступа. Общие тикеты и системный доступ реализуются отдельными проверяемыми политиками и аудитом.
- Не логируй пароли, токены, cookie, секреты и чувствительные тела запросов. Секреты держи в окружении; не добавляй реальные значения в Git.
- Не переписывай работающие модули, схему или инфраструктуру без доказанной необходимости. Не изменяй ранее согласованные бизнес-правила.

## Рабочий процесс

- Перед задачей изучай только относящиеся к ней модули, конфигурации и документы. Полный аудит репозитория делай лишь при объективной необходимости.
- Уточнения задавай через интерактивное окно с конкретными вариантами ответа; связанные вопросы объединяй в одном запросе. Не завершай работу только из-за уточнения: продолжай независимые части задачи, пока пользователь отвечает. Зависимые изменения выполняй после явного ответа; отсутствие ответа не считается согласием. Если интерактивный инструмент недоступен, задай краткий вопрос в сообщении и укажи это ограничение.
- Для изменений MySQL добавляй новую forward-only миграцию; не редактируй применённые миграции и исходную схему ради проверки. Сохраняй данные и используй отдельную тестовую БД.
- Для новой функциональности добавляй осмысленные тесты; проверяй затронутые пути и регрессии. Не объявляй проверку успешной, если команда или сервис фактически не запускались.
- После завершения каждого этапа обновляй относящуюся к нему документацию и инструкции запуска.
- Не переходи к следующему этапу разработки без отдельного указания пользователя.

## Команды проекта

Команды проверены по корневому `package.json`:

- `npm run build` — сборка shared, backend и frontend.
- `npm run typecheck` — проверка TypeScript во всех workspace.
- `npm run lint` — ESLint.
- `npm run format:check` — проверка Prettier.
- `npm test` — unit и HTTP-тесты.
- `npm run test:integration` — интеграционные тесты; используй отдельные MySQL/Redis согласно `documentation/DEVELOPMENT.md`.
- `npm run test:identity` и `npm run verify:identity` — identity-тесты выделенного окружения, сначала настрой его согласно документации.
- `npm run verify:compose -- --production` — проверка Docker/Nginx; persistence-вариант и правила безопасного выбора проекта описаны в `documentation/DOCKER.md`.
