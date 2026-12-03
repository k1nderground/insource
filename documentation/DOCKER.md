# Docker Compose и Nginx на macOS

Все команды выполняются из корня InSource. Локальный Node.js используется для установки зависимостей и smoke-тестов; контейнеры собирают свои зависимости самостоятельно.

## Установка и диагностика macOS

Определите архитектуру: `uname -m` (arm64 — Apple Silicon, x86_64 — Intel). Установите подходящий Docker Desktop по [официальной инструкции Docker для macOS](https://docs.docker.com/desktop/setup/install/mac-install/), перенесите приложение в Applications и запустите его. Первую настройку, лицензию и системные запросы пользователь выполняет самостоятельно. Подождите готовности Engine. Отдельные Homebrew-службы и установка Nginx на хост не требуются: Nginx входит в production-образ frontend.

```sh
command -v docker
docker version
docker info
docker compose version
docker context show
```

Нужен плагин `docker compose` (без дефиса), поддерживающий `!override`/`!reset` — Compose >=2.24.4, включая более новые major-версии. В проверенном окружении команда сообщала v5.7.0. Рабочий контекст — desktop-linux.

Если `docker` не найден, проверьте `/Applications/Docker.app/Contents/Resources/bin/docker` и `$HOME/.docker/bin/docker`. Для текущего терминала, если пользователь выбрал этот каталог при установке:

```sh
export PATH="$HOME/.docker/bin:$PATH"
docker version
```

Не создавайте вручную сокеты или привилегированные службы. Если клиент найден, но Server недоступен, запустите Docker Desktop и проверьте контекст. Наличие CLI ещё не означает доступность Engine. Homebrew проверяется `brew --version`; для уже установленного Docker Desktop он не нужен.

## Настройка окружения и портов

```sh
npm ci
node scripts/setup-env.mjs
```

Вторую команду выполняйте только при отсутствии `.env`: она намеренно не перезаписывает существующие секреты. Не выводите `docker compose config` с подставленными секретами в публичные логи — для проверки используйте `config --quiet`.

Порты контейнеров фиксированы, опубликованные порты хоста настраиваются отдельно:

| Переменная              | По умолчанию | Назначение                        |
| ----------------------- | ------------ | --------------------------------- |
| MYSQL_PUBLISHED_PORT    | 3306         | MySQL, только dev и loopback      |
| REDIS_PUBLISHED_PORT    | 6379         | Redis, только dev и loopback      |
| BACKEND_PUBLISHED_PORT  | 3000         | REST/Socket.IO напрямую в dev     |
| FRONTEND_PUBLISHED_PORT | 5173         | Vite в dev                        |
| NGINX_PUBLISHED_PORT    | 8080         | SPA, REST и Socket.IO через Nginx |

Текущий приватный `.env` для совместной работы с native-процессами использует 3308, 6381, 3002, 5174, 8080 соответственно. Native MYSQL_PORT/REDIS_URL/PORT/DEV_API_TARGET сохранены: Compose задаёт собственные внутренние адреса mysql:3306, redis:6379, backend:3000. При смене опубликованных frontend/Nginx портов включите соответствующий Origin в CORS_ORIGINS, сохранив нужные native Origins. Для Redis используйте сгенерированный hex-пароль; другие значения требуют URL encoding в REDIS_URL.

## Разработка в Docker

```sh
docker compose config --quiet
docker compose up --build -d --wait --wait-timeout 180
docker compose ps -a
docker compose logs --tail 100 backend worker frontend migrate
```

Frontend — localhost:5173 по умолчанию, localhost:5174 с текущим `.env`. Vite проксирует REST `/api` на backend. Dev Socket.IO подключается напрямую к опубликованному backend-порту. Исходники frontend/backend смонтированы read-only; изменять их нужно на хосте. Shared и зависимости требуют пересборки образов.

```sh
npm run verify:compose
npm run verify:compose -- --persistence
```

Скрипт читает `.env`, проверяет реальные сервисы и завершается с ошибкой при провале. Он не собирает и не запускает отсутствующий стек вместо пользователя. Без `--persistence` проверяет health, SPA/API, WebSocket, Worker с retry и операции приватного хранилища. С `--persistence` дополнительно создаёт свои UUID-маркеры, пересоздаёт контейнеры, проверяет сохранность MySQL/Redis AOF/файлов, удаляет только эти маркеры, останавливает стек, проверяет отсутствие SIGKILL/OOM и запускает его снова. Volumes не удаляются.

## Собранное приложение через Nginx

```sh
docker compose -f docker-compose.yml -f docker-compose.production.yml config --quiet
docker compose -f docker-compose.yml -f docker-compose.production.yml up --build -d --wait --wait-timeout 180
npm run verify:compose -- --production
```

Открыть http://localhost:8080 (или NGINX_PUBLISHED_PORT). В этом режиме frontend — Nginx со статической SPA; backend и Worker используют собранный ESM без tsx. MySQL, Redis и backend не имеют опубликованных host-портов. Доступ извне контейнерной сети идёт только через Nginx на loopback. Файловое хранилище — общий named volume backend/worker, без публичного HTTP location и без отдельного сервиса.

Конфигурация: `infrastructure/nginx/default.conf`.

- `/` — static files и SPA fallback на index.html, включая глубокие ссылки.
- `/api/` — backend:3000, Host, X-Forwarded-For и X-Forwarded-Proto; лимит запросов на IP.
- `/socket.io/` — HTTP/1.1 Upgrade/Connection и увеличенный read timeout.
- Security headers для SPA, запрет dotfiles, ограничение размера тела 10 MiB.
- WS_PATH рассчитан на `/socket.io`; при смене синхронно измените location и клиент.
- Реальные домены, SSL-сертификаты и публичный TLS listener на этапе 1 не настроены.

```sh
docker compose -f docker-compose.yml -f docker-compose.production.yml exec frontend nginx -t
curl --fail http://localhost:8080/api/v1/health/ready
curl -I http://localhost:8080/organizations/example
```

## Остановка, перезапуск и логи

Используйте тот же набор `-f` и то же имя `-p`, с которыми запустили стек. Следующие примеры — production-вариант:

```sh
docker compose -f docker-compose.yml -f docker-compose.production.yml stop --timeout 20
docker compose -f docker-compose.yml -f docker-compose.production.yml up -d --wait
docker compose -f docker-compose.yml -f docker-compose.production.yml restart backend worker frontend
docker compose -f docker-compose.yml -f docker-compose.production.yml logs -f --tail 100 backend worker frontend
docker compose -f docker-compose.yml -f docker-compose.production.yml ps -a
```

`migrate` должен завершиться с кодом 0, это не долгоживущий сервис. Остальные сервисы работают постоянно; MySQL, Redis, backend и frontend имеют healthcheck. Worker проверяется smoke-задачей, не фиктивным healthcheck процесса.

`docker compose down` удаляет контейнеры/сеть и сохраняет volumes. Не используйте `down -v`, `docker volume rm` и `docker system prune --volumes` для обычной работы или тестирования. `up -d --force-recreate --wait` пересоздаёт контейнеры с прежними named volumes. Для нового независимого окружения задайте `-p другое-имя`; volumes и сеть получают этот префикс.

Для использованных при проверке проектов:

```sh
docker compose -p insource-verify up -d --wait
docker compose -p insource-verify ps -a
npm run verify:compose -- --project insource-verify --persistence

docker compose -p insource-nginx-verify -f docker-compose.yml -f docker-compose.production.yml up -d --wait
docker compose -p insource-nginx-verify -f docker-compose.yml -f docker-compose.production.yml ps -a
npm run verify:compose -- --project insource-nginx-verify --production --persistence
```

Не запускайте два проекта с одинаковыми опубликованными портами. Dev и production test-проекты используют разные внешние listener-порты; в production DB/backend порты не публикуются.

## Диагностика

- `Cannot connect to the Docker daemon`: запустите Desktop, дождитесь Engine, проверьте `docker context ls` и `docker version`. Не меняйте DOCKER_HOST на случайный сокет.
- `address already in use`: `lsof -nP -iTCP:3000 -sTCP:LISTEN`, затем смените *_PUBLISHED_PORT в `.env`; не останавливайте чужой процесс без необходимости.
- Image pull/build зависает: проверьте сеть, доступ к Docker Hub и `docker system df`. Первый pull MySQL может быть долгим. Не удаляйте данные ради очистки кеша.
- MySQL unhealthy: `docker compose logs --tail 100 mysql`. Изменение MYSQL_PASSWORD в `.env` не меняет пароль внутри существующего volume: верните исходную конфигурацию либо выполните согласованную ротацию, не удаляйте volume.
- `migrate` завершился ошибкой: `docker compose logs migrate`; проверьте checksum/статус миграции. Не очищайте бизнес-таблицы и историю миграций ради повторного запуска.
- Nginx 502: проверьте health backend, `nginx -t` и логи frontend/backend. Имя backend разрешается только внутри Compose-сети.
- WebSocket не подключается: используйте Socket.IO-клиент, правильный WS_PATH и разрешённый Origin; проверьте Upgrade и Connection через smoke-тест. Простой raw WebSocket-клиент несовместим с протоколом Socket.IO.
- Изменения production SPA не видны: пересоберите frontend, проверьте кеш браузера. В production нет bind mount исходников.
- `npm ci` на хосте заменяет node_modules: сначала остановите native watchers, затем перезапустите их. На контейнерные зависимости хостовый node_modules не монтируется.

После итоговой проверки dev-проект insource-verify остановлен для экономии ресурсов; его volumes сохранены. Собранный проект insource-nginx-verify оставлен работающим на localhost:8080. Не создавайте одновременно другой проект на том же NGINX_PUBLISHED_PORT.

## Изменения этапа 2

Добавлен Mailpit (UI loopback 8025, SMTP loopback 1025 по умолчанию). Переменные MAILPIT_PUBLISHED_PORT/SMTP_PUBLISHED_PORT управляют host ports; COMPOSE_SMTP_HOST/PORT — внутренним SMTP, по умолчанию mailpit:1025. Native использует отдельные SMTP_HOST/PORT. Дополнительные переменные и политики — AUTHENTICATION.md.

Сеть получает настраиваемый DOCKER_SUBNET и фиксированный NGINX_PRIVATE_IP; production backend доверяет только этому /32. При обновлении старой сети этапа 1 один раз остановите и удалите контейнеры/сеть через `down` без `-v`, затем поднимите новый стек; named volumes сохраняются. Не меняйте subnet работающей сети без этой процедуры. Для выделенного identity-test окружения используются отдельные subnet/IP/ports и INSOURCE_ENV_FILE.

Nginx access log теперь исключает query strings и Referer, а Socket.IO также получает нормализованные forwarded headers. Публичное system:ping остаётся только диагностическим, user/chat events отсутствуют. Проверка реальной авторизации через прокси — `npm run verify:identity`, требует выделенный *_test env, см. DEVELOPMENT.md.

## Пересоздание только backend

Nginx использует upstream `insource_backend` с shared zone и `server backend:3000 resolve`; resolver `127.0.0.11` — DNS внутри Docker-сети, cache valid=5s. Это позволяет обновлять адрес backend без перезапуска Nginx. Конфигурация предназначена для контейнерного Nginx 1.27.3+; проверена на фактическом 1.30.7. Семантика resolve: [официальная документация Nginx](https://nginx.org/en/docs/http/ngx_http_upstream_module.html#server).

Production healthcheck frontend проверяет `/api/v1/health/ready` через Nginx, а не только статический index.html: устаревший/недоступный upstream больше не выглядит здоровым frontend.

Изолированный regression-тест действительно освобождает старый IP backend, временно резервирует его отдельным контейнером без volumes, пересоздаёт backend с другим IP и проверяет API через неизменённый контейнер Nginx:

```sh
node --env-file=.test-runtime/stage2.env scripts/verify-backend-recreation.mjs
```

Скрипт допускает только *_test deployment, удаляет свой временный контейнер в finally и не удаляет данные/volumes приложения. Не запускайте такой тест против рабочего проекта.

## Этап 5: авторизованный WebSocket и файлы

HTTP-процесс требует одноразовый auth ticket при Socket.IO handshake; verify-compose проверяет отказ без него, verify:chat — фактическую авторизованную доставку через Nginx. WS_PATH и динамический upstream DNS сохранены. Nginx принимает запрос до 26 MiB, multipart дополнительно ограничен 10 MiB на файл/25 MiB суммарно/5 файлов; JSON сохраняет прежний bodyLimit. Вложения находятся в существующем file_data под storage/attachments, без публичного location. Worker выполняет согласованную сверку orphan-файлов при старте и раз в минуту; нельзя удалять metadata или volume для проверки. Подробности: [CHAT_AND_FILES.md](CHAT_AND_FILES.md).

## Этап 6: durable notifications

Тот же Worker запускает отдельную BullMQ queue insource-notifications-<database> и диспетчер MySQL outbox. Backend подписан на insource:notifications:changed:<database>. Redis failure не удаляет события, после восстановления dispatcher продолжает работу; ошибки обработки ограничены 5 попытками и DEAD. Новые сервисы, порты и тома не добавляются; динамический Nginx upstream сохранён. Setup отдельной notification test DB выполняется только в существующем тестовом MySQL. Команды отказоустойчивости и фактические результаты: [STAGE_6_VERIFICATION.md](STAGE_6_VERIFICATION.md).

## Этап 7: reconciliation подписок

Новых сервисов/портов/volumes нет. Worker дополнительно запускает insource-subscriptions-<database>; MySQL хранит расписания/паузы/receipts/checkpoints, notifications outbox доставляет предусмотренные события. При обновлении сначала проверить 0008/0009 на *_test, затем сделать приватный mysqldump рабочего стенда. Не добавлять тестовые тарифы или подтверждения в основной проект.

`verify:subscriptions` оставляет паузу только на insource-auth-test; `verify:subscriptions -- --restored` проверяет исходные UUID/версии после полного пересоздания и идемпотентный resume. Docker DNS/Nginx upstream этапа 4, безопасные cookies и private service ports сохраняются. Команды и фактические результаты: [STAGE_7_VERIFICATION.md](STAGE_7_VERIFICATION.md).

При возобновлении остановленного основного проекта сначала запустите **только существующий MySQL** (`docker compose -p insource-nginx-verify -f docker-compose.yml -f docker-compose.production.yml start mysql`) и дождитесь его healthcheck. Затем сделайте приватный `mysqldump --single-transaction --no-tablespaces` и проверьте восстановление в отдельной тестовой БД. Только после этого выполняйте `up` для приложения/миграций. Команда `start backend worker` может запустить зависимый migration-контейнер; она не гарантирует сохранение прежней схемы. Отклонение, обнаруженное при возобновлении этапа 7, честно описано в STAGE_7_VERIFICATION.md. Не удаляйте volumes и не откатывайте DDL ради проверки.

## Этап 9. Административная панель

Сервисы, порты и схема доверия Nginx прежние. Worker публикует краткоживущий heartbeat в Redis. Логотип платформы использует подкаталог `branding` существующего volume файлов. Для альтернативных системных адресов задайте `SMTP_EXTRA_FROM` через запятую, указывая только адреса отправителя, подтверждённые у провайдера. Администратор может выбрать адрес из этого списка и `SMTP_FROM`.

Перед обновлением экземпляра на схеме этапа 7 запустите только его MySQL и проверьте историю миграций, затем снимите приватный дамп. На отдельной восстановленной копии проверьте миграции 0010–0013 и сохранность таблиц. После этого запускайте новую версию. Реальные платежи на локальном стенде отключены. См. [STAGE_9_VERIFICATION.md](STAGE_9_VERIFICATION.md).
