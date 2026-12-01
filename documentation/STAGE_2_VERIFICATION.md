# Проверка этапа 2 — 22 ноября 2026

Этап 2 реализован и проверен на macOS arm64. Этап 3 не начат. Проверки выполнены на реальных сервисах, а не только через разбор конфигураций.

## Утверждённые политики

Пользователь явно разрешил BLOCKED вход и чтение, запретив изменяющие операции; logout доступен. Сессии не имеют автоматического TTL, действуют до выхода или серверного отзыва. Новый вход завершает предыдущую сессию; изменение/восстановление пароля завершает все. Эти решения имеют приоритет над противоречащими пунктами первоначального задания этапа 2.

## Результаты

| Проверка                                                   | Результат                                                 |
| ---------------------------------------------------------- | --------------------------------------------------------- |
| Unit/HTTP без внешних сервисов                             | 13 тестов пройдено                                        |
| Identity integration на отдельной MySQL 8.4 / Redis 7.4    | 23 теста пройдено                                         |
| Базовая инфраструктура с native MySQL 9.5 / Redis 8.10     | 3 теста пройдено                                          |
| TypeScript strict, ESLint, Prettier, git diff --check      | Пройдено                                                  |
| Сборки shared/backend/frontend и Docker images             | Пройдено                                                  |
| npm audit --omit=dev                                       | 0 уязвимостей на момент проверки                          |
| Nginx syntax, SPA fallback, frontend assets, API, headers  | Пройдено на контейнере Nginx                              |
| Настоящий HTTP/SMTP identity flow через Nginx              | Пройдено                                                  |
| WebSocket, BullMQ task/retry, FileStorage                  | Пройдено                                                  |
| Пересоздание контейнеров с MySQL/Redis/file markers        | Данные сохранены, удалены только собственные маркеры      |
| Остановка mysql/redis/backend/worker/frontend/mailpit      | Все шесть завершились с exit=0; повторный запуск проверен |
| Browser: вход, изменение профиля, BLOCKED read-only, выход | Пройдено, также проверена ширина 375 px                   |

Identity-тесты покрывают неизвестного пользователя и неверный пароль, PENDING/DELETED, BLOCKED read-only, недействительную/явно истёкшую сессию, конкурентный вход, CSRF/Origin, защищённые поля, все роли и отзыв чужой сессии, принудительную смену пароля, lockout через разные IP, сброс счётчиков восстановлением, сроки/повторное применение ссылок, смену email, активацию, закрытый provisioning и откат транзакции при ошибке подключения организации.

Сквозной тест проверил Secure/HttpOnly/SameSite cookies, whitelist профиля, перезапись поддельного X-Forwarded-For, фактическую доставку письма Worker → SMTP → Mailpit, смену email, восстановление/смену пароля, logout и отсутствие секретных значений в логах. UI не сохраняет bearer tokens в localStorage.

Артефакты локальной проверки находятся в игнорируемой `.test-runtime/`: `stage2-identity-tests.log`, `stage2-baseline-tests.log`, `stage2-nginx-identity.log`, `stage2-infrastructure.log`, `stage2-main-smoke.log`, `auth-profile-readonly.jpg`. Они не являются данными для переноса в рабочую БД.

## Основной стек и данные

Основной Compose project: `insource-nginx-verify`. Запущены backend, worker, frontend/Nginx, MySQL, Redis и Mailpit; одноразовый migrate завершился успешно. Внешние адреса: приложение http://localhost:8080, тестовая почта http://localhost:8025. MySQL, Redis и backend не публикуют порты хоста. Проверенные images перенесены из изолированного тестового стека; основной стек прошёл повторный smoke test.

После проверки отдельный стек `insource-auth-test` остановлен для освобождения ресурсов; его volumes и приватный env сохранены. Основной стек продолжает работать.

При обновлении основной базы сохранены существующие volumes. До обновления users=0, sessions=0, settings=7; после users=0, sessions=0, settings=8. Дополнительная строка — mutex первого bootstrap. Реальные аккаунты/пароли не создавались тестами в основном стеке.

Исходная `insource_schema.sql` не изменена: SHA-256 `6c5ee250e7b8d64f6d827ac5f75a422f3d2d292503835c2b796867e06c0faa16`. Новых таблиц нет. Миграция `0002_identity_delivery.sql` добавляет purpose в email_verifications, lease-поля/индекс в email_outbox и строку блокировки bootstrap в platform_settings. Обе миграции применены успешно.

## Исправления, найденные при проверке

- Закрыта подмена IP через forwarded headers: доверяется только фиксированный адрес контейнера Nginx.
- Ожидание активной доставки письма при shutdown исправлено; lease обеспечивает повтор после аварии.
- Рабочие каталоги Vite доступны непривилегированному пользователю Docker без рекурсивного chown node_modules.
- Проверка после рестарта контейнеров больше не использует устаревшее keep-alive соединение; это была ошибка тестового скрипта.
- Токены ссылок находятся в fragment; Nginx access log не содержит query/Referer, журналы приложения не содержат bodies/cookies.

## Воспроизведение

Основной стек (с существующим приватным `.env`):

```sh
docker compose -p insource-nginx-verify -f docker-compose.yml -f docker-compose.production.yml up --build -d --wait --wait-timeout 180
docker compose -p insource-nginx-verify -f docker-compose.yml -f docker-compose.production.yml ps
docker compose -p insource-nginx-verify -f docker-compose.yml -f docker-compose.production.yml logs --tail 100 backend worker frontend
```

Создание первого администратора, только интерактивно:

```sh
docker compose -p insource-nginx-verify -f docker-compose.yml -f docker-compose.production.yml exec backend node dist/bootstrap-admin.js
```

Введите свой email и `CREATE FIRST ADMIN`, откройте письмо в Mailpit и задайте пароль по ссылке активации. Затем проверьте вход, профиль, смену email/пароля, восстановление и выход. Повторный bootstrap запрещён. Нет публичной регистрации с выбором роли.

Изолированное тестирование, создание env выполняется только один раз и не перезаписывает существующий файл:

```sh
npm run setup:identity-test
docker compose -p insource-auth-test --env-file .test-runtime/stage2.env -f docker-compose.yml -f docker-compose.production.yml -f infrastructure/docker/compose.identity-test.yml up --build -d --wait
IDENTITY_TEST_ENV=.test-runtime/stage2.env npm run test:identity
npm run verify:identity
node --env-file=.test-runtime/stage2.env scripts/verify-compose.mjs --project insource-auth-test --production --persistence
npm test
npm run typecheck
npm run lint
npm run format:check
```

Не используйте `down -v`, не переносите тестовые fixtures в основную базу. Секреты env и локальные данные исключены из Git. Правила повторного запуска и диагностика: [DEVELOPMENT.md](DEVELOPMENT.md), [DOCKER.md](DOCKER.md).

## Границы готовности

Все обязательные проверки этапа 2 выполнены с учётом двух явно согласованных политик. Первый реальный администратор требует действия оператора с собственным email; механизм проверен на изолированных fixtures. Локальная почта доставляется только в Mailpit. Публичный production с доменом/TLS и внешним SMTP не развёртывался и не заявляется проверенным. Доставка outbox имеет семантику at-least-once. Бизнес-провайдеры регистрации директора/сотрудника/клиента остаются закрытыми до реализации оплаты и организаций. Подробности безопасности и известные ограничения: [AUTHENTICATION.md](AUTHENTICATION.md).
