# Авторизация и пользователи — этап 2

## Утверждённая модель

Решения о противоречиях подтверждены пользователем 22 ноября 2026; см. STAGE_2_PLAN.md. Одновременно активна одна сессия. Новый вход отзывает предыдущую. Автоматического TTL нет: expires_at=NULL; cookie без Max-Age/Expires является браузерной сессией. Сохраняется обработка ненулевого expires_at для явного серверного истечения. Выход, новый вход, смена/сброс пароля, подтверждение смены email и административный отзыв прекращают доступ на сервере. При третьей последовательной security-блокировке требуется recovery, старые сессии завершаются.

BLOCKED — отдельная бизнес-блокировка: верный пароль позволяет войти и читать собственный профиль/доступные данные. Все изменяющие профиль/пароль/сессии административные операции запрещены, кроме выхода. Причина показывается только после успешной аутентификации. DELETED и PENDING не входят. Security lockout не отменяется бизнес-статусом BLOCKED. Recovery предназначен для ACTIVE с подтверждённой почтой; заблокированному пользователю для изменения данных требуется разблокировка администратором.

## Слои и публичные интерфейсы

- shared/src/identity.ts: роли, разрешения, DTO и строгие схемы запросов.
- modules/users/{service,repository,routes}.ts: публичный users service, SQL пользователей и собственный профиль.
- modules/auth/{service,repository,http}.ts: policy/транзакции, SQL auth-таблиц и REST/CSRF/cookies.
- security/: Argon2id, strength policy, случайные токены и HMAC CSRF.
- mail/: централизованный зашифрованный outbox и SMTP-доставка отдельным Worker.
- modules/audit: публичная функция записи безопасных identity-событий в существующий audit_logs; login_attempts сохраняет попытки.

Модули импортируют соседей только через index.ts. Auth не читает таблицу users напрямую: работает через публичный UsersService. Транзакции используют одно соединение и блокируют пользователя перед сессиями/токенами. TenantContext создаётся через organizationContext и переданный MembershipAccess, не через доверие к organization_id. Полные membership policies и управление организациями подключаются на этапе 3; системные роли не получают неявного tenant bypass.

## Пароли

Argon2id: memory=65536 KiB, timeCost=3, parallelism=1; AUTH_ARGON_MEMORY допускает только >=19456 KiB. Тестовое окружение использует 19456 KiB и те же три прохода. Это выше [минимального профиля OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). От 10 Unicode-символов, до 128 UTF-16 единиц/512 bytes; некорректный Unicode отклоняется. zxcvbn score >=3 плюс запрет типичных русских/английских паролей. Нет требования определённого набора спецсимволов. Пароли не логируются и не возвращаются; API возвращает только whitelist профиля.

Смена требует текущий пароль и отзывает все сессии/незавершённые ссылки. must_reset_password поддерживает импортированные первоначальные пароли: обычные операции запрещены до смены. Согласно ТЗ обычный employee задаёт пароль самостоятельно по activation link, временный пароль для него внутренний provisioning не принимает.

## Сессии и CSRF

256-bit random session ID передаётся только cookie; MySQL хранит SHA-256, не raw token. SHA-256 здесь относится к высокоэнтропийным случайным токенам, не паролям. Сервер каждый раз читает актуальные status/role/session из MySQL. Redis не кеширует авторизацию — отзыв не зависит от согласованности двух хранилищ.

Cookie: HttpOnly, host-only (Domain отсутствует), SameSite=Lax, Path=/api/v1, Secure при NODE_ENV=production. Клиент не использует localStorage/sessionStorage. На localhost современные браузеры позволяют Secure cookies при локальном HTTP; для публичного production требуется HTTPS. AUTH_APP_URL вне localhost в production обязан быть HTTPS.

Перед POST/PATCH/DELETE клиент получает GET /auth/csrf. Сервер устанавливает отдельный HttpOnly nonce cookie и возвращает HMAC(nonce + текущий session token); после login токен CSRF меняется. Сервер проверяет HMAC constant-time, точный Origin allowlist и Sec-Fetch-Site. Это защищает также login/logout/recovery до аутентификации. Разрешение Origin не является аутентификацией. Все identity-ответы Cache-Control: no-store.

Frontend AuthProvider получает session с сервера, защищает маршруты, сбрасывает состояние при 401, обновляет профиль при ACCOUNT_READ_ONLY/PASSWORD_CHANGE_REQUIRED. Сервер проверяет права независимо от UI.

## RBAC

| Роль             | Собственный профиль/пароль/сессия | Чтение платформы (контракт) | Изменение платформы / отзыв чужих сессий |
| ---------------- | --------------------------------- | --------------------------- | ---------------------------------------- |
| PLATFORM_ADMIN   | Да                                | Да                          | Да                                       |
| PLATFORM_SUPPORT | Да                                | Да                          | Нет                                      |
| ORG_DIRECTOR     | Да                                | Нет                         | Нет                                      |
| ORG_EMPLOYEE     | Да                                | Нет                         | Нет                                      |
| CLIENT           | Да                                | Нет                         | Нет                                      |

Собственная безопасность Support Staff не является администрированием чужих данных. Разрешения platform.read/platform.write — задел, бизнес-маршруты платформы не опубликованы. BLOCKED и must_reset_password дополнительно ограничивают разрешённые операции. Клиент не может изменить role/status/org/permissions/email через PATCH profile; неизвестные поля отклоняются, а не игнорируются.

## Почта, ссылки и изменение email

Email verification/activation — 7 календарных дней; password recovery — 30 минут. Повторный запрос каждого типа — не чаще 5 минут. Recovery принимает только ACTIVE и подтверждённую почту, но всегда отвечает 202 одинаково, включая неизвестные/неподтверждённые аккаунты и cooldown. Resend activation/verification также всегда отвечает 202.

email_verifications и password_resets сохраняют только SHA-256 токена. used_at выставляется в одной транзакции с изменениями пользователя и отзывом сессий; SELECT FOR UPDATE исключает повторное/конкурентное использование. Purpose различает VERIFY_EMAIL, CHANGE_EMAIL, ACTIVATE_ACCOUNT. Новый email не заменяет старый до подтверждения; запрос требует текущий пароль. Уникальность email сохраняет исходный индекс; конфликты подтверждения не раскрывают владельца другого аккаунта.

Письмо содержит ссылку с #token=..., а не query string. React сохраняет токен только в памяти страницы и удаляет fragment из адресной строки; действие выполняется кнопкой, не побочным эффектом GET. Nginx access log содержит $uri без query/Referer; backend логирует route template без body/headers. Секреты не передаются в BullMQ/Redis.

Outbox использует существующий email_outbox. Payload шифруется AES-256-GCM ключом, полученным из AUTH_TOKEN_SECRET с отдельным контекстом mail-outbox-v1. После доставки payload очищается. Worker получает lease с SKIP LOCKED, делает SMTP вне транзакции, подтверждает запись по processing_token; зависшие leases возвращаются через 2 минуты. До 5 попыток, задержка 30 секунд. Доставка at-least-once: сбой после SMTP до ack может создать повторное письмо, но ссылка остаётся одноразовой. Поля last_error и логи содержат только безопасные коды. AUTH_TOKEN_SECRET нельзя менять без обработки недоставленного outbox: старые зашифрованные payload не расшифруются.

Локальный Mailpit не отправляет письма наружу. По умолчанию SMTP внутри Compose — mailpit:1025; UI доступен только на loopback. Для собственного SMTP задаются COMPOSE_SMTP_HOST/PORT и SMTP_SECURE/REQUIRE_TLS/USER/PASSWORD; внешний production SMTP без TLS отклоняется. Реальные письма во время разработки/тестов не отправлялись.

## Защита от перебора

- Счётчик неудач и locked_until в users сохраняются в MySQL под блокировкой строки: смена IP/перезапуск Redis не обходят 5 попыток → 15 минут.
- 3 последовательных lockout требуют email recovery; успешный login прерывает последовательность, успешная смена/reset очищает ошибки и блокировки.
- Redis ограничивает login по IP: AUTH_IP_LIMIT=30 за минуту, публичные mail requests — AUTH_MAIL_IP_LIMIT=10 за 5 минут с IP и 1 за 5 минут на email/назначение. Redis keys — хеши с секретом, без email/IP/token в открытом виде.
- Token submission — AUTH_TOKEN_IP_LIMIT=20 в минуту на IP. Дополнительно действуют базовый HTTP limiter и Nginx limit_req.
- Отказы при неправильном пароле, неизвестном аккаунте, PENDING/DELETED и security lockout имеют одинаковые code/status/message. Dummy Argon2 verify используется для неизвестных/беспарольных аккаунтов.
- В production Fastify доверяет только фиксированному IP frontend/Nginx /32. Nginx заменяет X-Forwarded-For адресом клиента, не сохраняет присланную цепочку. В dev без Nginx trustProxy выключен; через Vite IP-лимит применяется к proxy, поэтому для проверки реального IP используется Nginx.

## Регистрация и первый администратор

Публичных /register и выбора роли нет. AuthService.provision требует ProvisioningGate, по умолчанию gate отсутствует и вызов отклоняется. Будущая организация/платёж/код проверяются gate.authorize, а связь создаётся gate.attach на том же соединении и в той же транзакции, что user/token/outbox. Для директора organizationId может отсутствовать до создания организации внутри attach; для клиента/сотрудника нужен действующий organizationId. Роль выводится из flow на сервере. До подключения business gate эти процессы намеренно недоступны.

Клиент/директор могут передать первоначальный пароль только через доверенный будущий бизнес-процесс; employee получает activation link и задаёт пароль сам. Неадресованные employee seats до выбора email остаются задачей этапа 3: для них нельзя создавать фальшивые аккаунты или обходить бизнес-процесс.

Первый PLATFORM_ADMIN создаётся только интерактивной внутренней командой. Она блокирует одну bootstrap-строку, проверяет отсутствие любого администратора и создаёт PENDING без пароля. Повторный bootstrap запрещён, включая одновременно запущенные команды; при отсутствии bootstrap migration — fail closed. Пароль задаёт сам владелец email по activation link. Администратор не устанавливает чужой пароль.

```sh
# Native (uses root .env and its database)
npm run bootstrap:admin

# Running compiled Docker stack (operator must choose their own real email)
docker compose -p insource-nginx-verify -f docker-compose.yml -f docker-compose.production.yml exec backend node dist/bootstrap-admin.js
```

Требуется TTY и ввод CREATE FIRST ADMIN. Не передавайте пароль аргументом, через SQL или в Git. Для локального SMTP откройте http://localhost:8025, найдите activation email и задайте пароль в InSource. Ссылка действует 7 дней; при необходимости /resend-verification. Это не публичная регистрация. Если в выбранной БД уже есть администратор, используйте существующий аккаунт/recovery, не удаляйте его ради bootstrap.

## Переменные окружения

| Переменные                                           | Назначение                                                                        |
| ---------------------------------------------------- | --------------------------------------------------------------------------------- |
| AUTH_APP_URL / AUTH_PRODUCTION_APP_URL               | Адрес email links native/dev / Docker production; внешний production только HTTPS |
| AUTH_COOKIE_NAME                                     | Имя cookie и префикс CSRF cookie; разные для параллельных окружений               |
| AUTH_ARGON_MEMORY                                    | KiB памяти Argon2id, default 65536, min 19456                                     |
| AUTH_IP_LIMIT                                        | Login/IP/minute, default 30                                                       |
| AUTH_MAIL_IP_LIMIT                                   | Публичные mail requests/IP/5 minutes, default 10                                  |
| AUTH_TOKEN_IP_LIMIT                                  | Token submissions/IP/minute, default 20                                           |
| HTTP_RATE_LIMIT                                      | Общий HTTP limit/IP/minute, default 100; учитывайте общие NAT при настройке       |
| TRUST_PROXY_CIDRS                                    | Только явно доверенные proxy IP/CIDR; production Compose задаёт Nginx /32         |
| SMTP_HOST/PORT                                       | Native SMTP                                                                       |
| COMPOSE_SMTP_HOST/PORT                               | SMTP в Docker, default mailpit:1025                                               |
| SMTP_SECURE / SMTP_REQUIRE_TLS                       | Implicit TLS / обязательный STARTTLS; строки true/false                           |
| SMTP_USER / SMTP_PASSWORD / SMTP_FROM                | SMTP учётные данные и отправитель; реальные секреты только в private env          |
| MAILPIT_PUBLISHED_PORT / SMTP_PUBLISHED_PORT         | Host loopback UI/SMTP ports                                                       |
| DOCKER_SUBNET / NGINX_PRIVATE_IP / INSOURCE_ENV_FILE | Сеть доверенного proxy и изоляция env разных стендов                              |

Механизмы ограничений не отключаются нулевыми значениями: env validation требует положительные безопасные минимумы. Пороги ТЗ 5/15 минут/3 и сроки 7 дней/30 минут/5 минут фиксированы согласованной политикой; новый TTL сессии самовольно не добавлен.

## Подключение этапа 3

Неадресованные места теперь представлены organization_employees с nullable user_id. Claim по одноразовой ссылке создаёт PENDING аккаунт через существующий provisioning в общей транзакции; email и пароль выбирает сотрудник через письмо активации. Публичная регистрация CLIENT доступна только с действительным кодом разрешённой организации. Универсального выбора роли нет. Подробности: [ORGANIZATIONS.md](ORGANIZATIONS.md).

Локальный Docker-стенд на HTTP использует cookies без атрибута Secure, когда `AUTH_APP_URL` указывает на `localhost`, `127.0.0.1` или `[::1]`, а hostname запроса совпадает с заданным. Safari может отклонять Secure cookies на таком HTTP-адресе. Для HTTPS и production-адресов вне loopback применяется Secure. Проверки подписи CSRF, Origin и SameSite сохраняются.
