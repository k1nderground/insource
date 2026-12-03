# InSource

Основа многопользовательской SaaS-платформы технической поддержки. Этап 2: авторизация и пользователи на проверенной инфраструктуре этапа 1. Бизнес-регистрация через организации/оплату/коды подготовлена внутренними интерфейсами; публичной универсальной регистрации нет.

Стек: React, TypeScript strict, Vite, Fastify REST, Socket.IO, MySQL, Redis, BullMQ. npm workspaces: frontend, backend, shared. HTTP и Worker — процессы одного модульного монолита.

Авторизация: [AUTHENTICATION.md](documentation/AUTHENTICATION.md). REST: [API.md](documentation/API.md).

## Требования и установка

Node.js >=22.13, npm >=10, Docker Engine и Docker Compose >=2.24.4. Для native-разработки нужны MySQL >=8.0.16 и Redis >=7. Все команды ниже выполняются из корня репозитория.

```sh
npm ci
node scripts/setup-env.mjs
npm run build -w shared
```

setup-env создаёт приватный `.env` со случайными локальными паролями и секретами и отказывается перезаписывать существующий файл. `.env.example` содержит только шаблон. Не используйте шаблонные значения в production. В браузер попадают только VITE_*: секреты туда не добавлять.

## Docker: полный локальный запуск

Установка Docker Desktop на macOS, настройка портов, Nginx и диагностика: [DOCKER.md](documentation/DOCKER.md). Nginx работает внутри frontend-контейнера; установка на хост не нужна.

```sh
docker compose up --build -d --wait --wait-timeout 180
docker compose logs -f backend worker
docker compose exec backend npx tsx src/jobs/smoke-cli.ts
```

Порты по умолчанию: frontend http://localhost:5173. REST readiness: http://localhost:3000/api/v1/health/ready. MySQL и Redis опубликованы только на loopback. Compose ждёт healthchecks, выполняет миграции отдельным одноразовым процессом и затем запускает приложение. Данные БД, Redis AOF и файлы сохраняются в named volumes. Порты хоста задаются через *_PUBLISHED_PORT; текущий приватный `.env` использует frontend 5174, backend 3002, MySQL 3308 и Redis 6381, чтобы не конфликтовать с native-приложениями.

```sh
docker compose stop
docker compose down
```

`down` сохраняет volumes. `down -v` удалит данные — для обычной остановки не использовать.

## Разработка на хосте

```sh
docker compose up -d mysql redis
npm run migrate
npm run dev
```

`npm run dev` запускает Vite, HTTP и отдельный Worker. Можно запускать их отдельно: `npm run dev:frontend`, `npm run dev:backend`, `npm run dev:worker`. Shared изменяется с пересборкой `npm run build -w shared` и перезапуском backend/worker. Vite проксирует `/api` на backend; `DEV_API_TARGET` задаёт внутренний адрес. Для подключения Socket.IO напрямую используйте порт 3000, path `/socket.io`, разрешённый Origin. В production Nginx проксирует тот же path.

При использовании собственных MySQL/Redis измените адреса и пароли в `.env`. Базу и пользователя создайте заранее; мигратор не создаёт базы и не требует глобальных привилегий. Используйте отдельную пустую dev/test БД, не production. `.env`, созданный в текущей сессии, может указывать на временные тестовые порты — перед обычным запуском верните MYSQL_PORT=3306, PORT=3000, DEV_API_TARGET=http://127.0.0.1:3000 и Redis порт 6379. Compose задаёт фиксированные внутренние HOST/PORT независимо от локальной настройки.

## Команды

| Команда                                                | Назначение                                                              |
| ------------------------------------------------------ | ----------------------------------------------------------------------- |
| `npm run build`                                        | Shared → backend → frontend                                             |
| `npm run typecheck`                                    | Проверка типов всех пакетов                                             |
| `npm run lint`                                         | ESLint, React hooks, границы модулей                                    |
| `npm run format` / `npm run format:check`              | Prettier                                                                |
| `npm test`                                             | Unit и HTTP-тесты без внешних сервисов                                  |
| `npm run test:integration`                             | Реальные MySQL/Redis/BullMQ/WebSocket; читает `.env`                    |
| `npm run bootstrap:admin`                              | Интерактивный bootstrap первого администратора в native БД              |
| `npm run setup:identity-test`                          | Создать отдельный приватный env для тестов этапа 2                      |
| `npm run test:identity`                                | Тесты auth/users на выделенном окружении (IDENTITY_TEST_ENV обязателен) |
| `npm run verify:identity`                              | Сквозной REST/SMTP тест через Nginx, только *_test БД                   |
| `npm run migrate`                                      | Применить исходную схему и последующие SQL-миграции                     |
| `npm run verify:compose -- --production --persistence` | Реальный тест Nginx/контейнеров, сохранности данных и остановки         |
| `npm run queue:test`                                   | Отправить задачу и дождаться Worker, включая retry                      |

Integration-тесты применяют миграции к настроенной БД. Запускайте на отдельной пустой тестовой БД; существующие бизнес-таблицы без истории миграций автоматически не принимаются. Для теста очереди остановите внешний Worker, если проверяете число попыток изолированно.

## Production-заготовка

```sh
docker compose -f docker-compose.yml -f docker-compose.production.yml up --build -d --wait --wait-timeout 180
```

SPA/Nginx: http://localhost:8080. В этом варианте MySQL, Redis и backend не публикуют порты хоста. Это заготовка, не готовый безопасный публичный production: нужны TLS termination, секреты из secret manager, отдельные права мигратора, резервные копии и мониторинг. Не публикуйте MySQL/Redis наружу. Подробности и ограничения: [архитектура](documentation/ARCHITECTURE.md), [решения](documentation/DECISIONS.md), [проверки](documentation/VERIFICATION.md).

## Авторизация и первый вход

Страница входа: http://localhost:8080/login для собранного локального стека; профиль защищён сессией. Сначала оператор создаёт первого администратора (TTY):

```sh
docker compose -p insource-nginx-verify -f docker-compose.yml -f docker-compose.production.yml exec backend node dist/bootstrap-admin.js
```

Введите собственный email и подтверждение CREATE FIRST ADMIN. Пароль командой не устанавливается: откройте Mailpit на http://localhost:8025, перейдите по activation link и задайте пароль самостоятельно. После этого можно войти в InSource. Повторный bootstrap запрещён. Не используйте тестовые пароли или fixtures в рабочей базе. Никто из пользователей не может выбрать себе роль через публичный API.

По вашему решению BLOCKED имеет доступ только для чтения, сессия не имеет автоматического TTL. Новый вход завершает предыдущую сессию. Подробные политики, безопасные cookies/CSRF и почта описаны в [AUTHENTICATION.md](documentation/AUTHENTICATION.md). Тестовый SMTP локальный, настоящие внешние письма не отправляются.

Результаты 39 автоматизированных тестов, реальных Docker/Nginx/SMTP и браузерных проверок, изменения схемы и инструкции ручной проверки: [отчёт этапа 2](documentation/STAGE_2_VERIFICATION.md).

## Организации и сотрудники

Этап 3: кабинеты директора/сотрудника, организации, категории, свободные места и самостоятельная активация, регистрация клиентов по коду и несколько организаций клиента. Интерфейс: http://localhost:8080/organizations. Создание организации доступно только внутреннему доверенному платёжному адаптеру; публичного обхода оплаты нет. Подробности и команды тестирования: [ORGANIZATIONS.md](documentation/ORGANIZATIONS.md), результаты: [STAGE_3_VERIFICATION.md](documentation/STAGE_3_VERIFICATION.md).

## Тикеты

Этап 4: [списки тикетов](http://localhost:8080/tickets), создание клиентом, назначения/передачи, подтверждение результата, история и общие тикеты с бессрочным ожиданием. Контракты и утверждённые правила: [TICKETS.md](documentation/TICKETS.md). Проверки: [STAGE_4_VERIFICATION.md](documentation/STAGE_4_VERIFICATION.md). Чат, файлы, уведомления и рейтинги остаются следующими этапами.

Этап 5: в карточке тикета доступны переписка в реальном времени и приватные вложения. Правила, API, восстановление и участие поддержки: [CHAT_AND_FILES.md](documentation/CHAT_AND_FILES.md). Проверки: [STAGE_5_VERIFICATION.md](documentation/STAGE_5_VERIFICATION.md).

Этап 6: [центр уведомлений](http://localhost:8080/notifications), личный счётчик, прочтение/логическое удаление, приватные realtime-подсказки и transactional outbox. Матрица и контракты: [NOTIFICATIONS.md](documentation/NOTIFICATIONS.md); проверки: [STAGE_6_VERIFICATION.md](documentation/STAGE_6_VERIFICATION.md).

## Тарифы и подписки

Этап 7: [каталог](http://localhost:8080/tariffs), подписка в кабинете директора и [управление биллингом](http://localhost:8080/billing/admin) для администратора. Тарифы создаются и публикуются администратором: начальные коммерческие цены/лимиты не выдумываются. Версии условий и оплаченные периоды сохраняются; смена требует доверенного подтверждения и начинается после всех приобретённых периодов. Есть глобальная/выборочная пауза и аудируемые временные возможности.

Организация без подписки сохраняет чтение и работу уже принятых тикетов; новые операции ограничены. Временные возможности не являются оплатой. Публичного renewal/payment-simulation endpoint нет. Платёжное оформление на этапе 8 доступен в изолированном режиме DEMO. Подробности и API: [BILLING.md](documentation/BILLING.md), результаты: [STAGE_7_VERIFICATION.md](documentation/STAGE_7_VERIFICATION.md). Первый администратор создаётся прежним защищённым bootstrap выше; тестовые фикстуры на основном стенде не запускать.

Этап 8: [платёжные заказы и Т-Банк СБП](documentation/PAYMENTS.md), [результаты проверки](documentation/STAGE_8_VERIFICATION.md).

Этап 9: [административная панель](documentation/ADMINISTRATION.md) и [результаты проверки](documentation/STAGE_9_VERIFICATION.md).

Этап 11 — [архив и экспорт организаций](documentation/STAGE_11_VERIFICATION.md).

Этап 12 — [рейтинг клиентов](documentation/STAGE_12_VERIFICATION.md).
