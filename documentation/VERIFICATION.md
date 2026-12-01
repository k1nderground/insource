# Итоговая проверка этапа 1 — 22 ноября 2026

Этап 1 завершён. Проверена работа реальных Docker-контейнеров, Nginx, приложения и постоянных volumes. Ограничение предыдущего отчёта о невозможности контейнерной проверки устранено. Реальные домены/TLS и функции этапа 2 не настраивались.

## Диагностика и причина исходной проблемы

В предыдущей сессии shell сообщал `docker: command not found`. Тогда отсутствие самого Desktop/Engine не было установлено отдельной проверкой, поэтому формулировка «Docker отсутствует» была недостаточно точной. В текущем окружении обнаружены Docker Desktop в /Applications/Docker.app, пользовательский CLI через ~/.docker/bin/docker, Compose plugin и работающий daemon. CLI/plugin symlinks настроены; доступ к Engine из Codex есть. Переустановка и административные права не потребовались. Nginx на macOS не установлен и не нужен: используется настоящий Nginx production-образа frontend. Homebrew доступен.

Проверенные версии:

| Компонент           | Версия/платформа                                    |
| ------------------- | --------------------------------------------------- |
| macOS               | arm64, Apple Silicon                                |
| Docker Desktop      | 4.99.0                                              |
| Docker CLI / Engine | 29.9.3, desktop-linux, linux/arm64                  |
| `docker compose`    | v5.7.0, современный plugin с интерфейсом Compose V2 |
| MySQL в контейнере  | 8.4.13                                              |
| Redis в контейнере  | 7.4.12                                              |
| Nginx в контейнере  | 1.30.7                                              |
| Node.js             | хост 22.22.2, контейнер 22.23.5                     |

## Найденные и исправленные ошибки

1. Порты 3000 и 5173 заняты native-приложениями. Добавлены независимые *_PUBLISHED_PORT. В приватном `.env` для Docker выбраны 3002/5174/3308/6381; Nginx — 8080. Native PORT/MYSQL_PORT/REDIS_URL/DEV_API_TARGET сохранены. CORS дополнен Origin frontend-порта. Все dev listener-порты привязаны к 127.0.0.1.
2. Production override наследовал dev host-порты MySQL/Redis/backend. Теперь они не публикуются; извне контейнерной сети доступен только Nginx на loopback. Для production migrator явно установлен NODE_ENV=production.
3. У frontend не было healthcheck. Добавлена проверка Vite в dev и Nginx в production; frontend получает init и stop_grace_period.
4. Прокси возвращал одновременно security headers Nginx и Helmet, например `nosniff, nosniff` и противоречивые X-Frame-Options. Nginx скрывает одноимённые upstream headers и возвращает единый набор CSP/Frame/Referrer/nosniff.
5. Широкое правило **/storage исключало исходник backend/src/storage из Docker context и Git. Dev bind mount маскировал проблему, а production smoke-test получил MODULE_NOT_FOUND. Исключения ограничены каталогами данных backend/storage и корневым storage; исходный адаптер теперь попадает в Git и собранный образ. Изменение index.ts адаптера — только форматирование, без изменения логики.

Существующие Dockerfile оказались рабочими после исправления build context, их переписывать не потребовалось. SQL и структура модулей не изменены.

## Реальные проверки

| Проверка                                   | Dev: insource-verify                    | Production: insource-nginx-verify                  |
| ------------------------------------------ | --------------------------------------- | -------------------------------------------------- |
| Сборка frontend/backend/Worker/migrator    | Успешно, Linux/arm64                    | Успешно, multi-stage, ESM + статическая SPA        |
| MySQL/Redis/backend/frontend               | Healthy                                 | Healthy                                            |
| Миграция исходной схемы и повторный запуск | Exit 0                                  | Exit 0                                             |
| Отдельный Worker                           | Реальная задача и retry                 | Реальная задача и retry                            |
| SPA и глубокая ссылка                      | HTTP 200 через Vite                     | HTTP 200 через Nginx                               |
| REST readiness                             | MySQL=true, Redis=true через Vite proxy | MySQL=true, Redis=true через Nginx                 |
| WebSocket ping/pong                        | Через опубликованный backend            | Через Nginx Upgrade, реальное соединение Socket.IO |
| Приватный FileStorage                      | Upload/download/exists/delete           | Те же операции из dist/storage/index.js            |
| Общий файловый volume backend/worker       | Worker читает файл backend              | Worker читает файл backend                         |
| Сохранность после force-recreate           | MySQL, Redis AOF и файл сохранились     | MySQL, Redis AOF и файл сохранились                |
| Полная остановка и повторный запуск        | Пройдено                                | Пройдено                                           |
| Публичные внутренние сервисы               | Только host loopback                    | Host ports MySQL/Redis/backend отсутствуют         |

Для persistence создавались только собственные UUID-маркеры в platform_settings, Redis и FileStorage; после успешной проверки удалены только они. Сравнивались ID контейнеров до/после: контейнеры действительно пересозданы, а данные остались. Volumes не удалялись, существующая схема/данные не очищались. Проекты имеют независимые namespaced volumes; native MySQL/Redis не использовались для этой проверки сохранности.

Коды остановки production: MySQL=0, Redis=0, backend=0, worker=0, frontend/Nginx=0. В dev MySQL/Redis=0, npm/tsx/Vite wrappers=143 (нормальное завершение по SIGTERM), без SIGKILL=137, OOM и shutdown timeout. Затем стеки успешно поднялись и повторно прошли smoke-test.

`nginx -t` прошёл внутри настоящего frontend-контейнера. Проверены загрузка production JS/CSS, SPA fallback, REST proxy, отсутствие дублирования security headers и WebSocket через Nginx. Отдельный краткоживущий изолированный network fixture с тем же Nginx-образом подтвердил доставку Host и X-Forwarded-Proto и замену поддельного X-Forwarded-For адресом клиента. Fixture-контейнеры и сеть после теста удалены; volumes у них отсутствовали.

В браузере http://localhost:8080 реально отрендерил React-приложение со статусами Backend/MySQL/Redis «Доступен» — это подтверждает исполнение SPA и запрос API через Nginx, а не только выдачу HTML.

Дополнительные проверки:

- 8 unit/HTTP-тестов прошли.
- 3 integration-теста прошли с подключением к Docker MySQL 8.4/Redis 7.4 через опубликованные dev-порты: миграция, UTC, transaction rollback, retry/terminal failure BullMQ, реальный HTTP/WebSocket.
- TypeScript strict, ESLint и Prettier прошли. Сборка shared/backend/frontend прошла внутри Linux-контейнеров.
- В базе 48 таблиц: исходные 47 + infrastructure_migrations. Бизнес-схема не переписана.
- Рабочие логи просмотрены: критических ошибок после исправлений нет; первая ошибка system.smoke является преднамеренной проверкой retry и завершается успехом.
- `.env`, runtime files, data и dist игнорируются; секреты не добавлены в versionable файлы. SQL SHA-256 остался `6c5ee250e7b8d64f6d827ac5f75a422f3d2d292503835c2b796867e06c0faa16`.

## Повторение проверки и состояние окружения

Команды и инструкции установки macOS, эксплуатации и диагностики: [DOCKER.md](DOCKER.md).

```sh
npm run verify:compose -- --project insource-nginx-verify --production
npm run verify:compose -- --project insource-nginx-verify --production --persistence
```

Вторая команда пересоздаёт и останавливает/запускает только указанный проект. Не запускать против чужого окружения без согласования. Volumes не удаляются. Локальные диагностические логи находятся в игнорируемом `.test-runtime/`.

После проверки dev-проект insource-verify остановлен для экономии ресурсов, данные сохранены. Production-проект insource-nginx-verify оставлен работающим на localhost:8080; мигратор — exited(0), остальные сервисы — running, четыре healthchecks — healthy. Native-приложения не останавливались.

## Изменённые файлы в этом продолжении

- .dockerignore, .gitignore — исправлены границы исключения каталогов данных.
- .env.example — опубликованные host-порты; приватный .env — локальные значения портов/CORS, не в Git.
- docker-compose.yml — параметризация портов, frontend health/lifecycle.
- docker-compose.production.yml — закрытые внутренние порты, healthcheck Nginx, режим migrator.
- infrastructure/nginx/default.conf — устранено дублирование headers.
- scripts/verify-compose.mjs, scripts/verify-proxy-headers.mjs, package.json — повторяемая реальная проверка.
- backend/src/storage/index.ts — только форматирование ранее ошибочно игнорируемого исходника.
- README.md и documentation/{DOCKER,VERIFICATION,ARCHITECTURE,PROJECT_STRUCTURE,DEVELOPMENT,DECISIONS}.md — актуальные инструкции и результаты.

## Оставшиеся ограничения

Блокирующих проблем этапа 1 нет. Публичное production-развёртывание, TLS/домены, резервное копирование, разграничение runtime/migration привилегий и бизнес-функции последующих этапов остаются отдельными задачами. Локальное файловое хранилище и in-process события не рассчитаны на несколько host. MySQL DDL не откатывается общей транзакцией. SQL splitter не поддерживает процедуры/semicolon внутри строк. BullMQ 5 имеет deprecation warnings транзитивных cron-parser/node-abort-controller; сборка сообщила 0 известных уязвимостей. Переход к этапу 2 не выполнялся.
