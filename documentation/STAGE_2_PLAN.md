# Этап 2: план и утверждённые политики

Аудит: auth/users — пустые модули; SQL уже содержит users, user_sessions, email_verifications, password_resets, login_attempts, email_outbox. Исходный SQL и миграция 0001 не изменяются.

Пользователь уточнил противоречия 22 ноября 2026:

- ТЗ §13.5 имеет приоритет: BLOCKED может войти и читать собственные данные/доступную историю, но не изменять данные. Изменяющие действия запрещаются сервером; logout разрешён как безопасное завершение доступа. DELETED/PENDING не входят.
- ТЗ §5: сессия без автоматического TTL, до logout/нового входа/отзыва/смены пароля. Nullable expires_at поддерживается при серверном отзыве/миграциях; истёкшие записи не принимаются. Cookie без Max-Age — браузерная сессия. Одна активная сессия, новый вход отзывает предыдущую.
- Email verification: 7 календарных дней; recovery: 30 минут; повторная отправка: 5 минут.
- 5 неверных паролей → 15 минут; 3 последовательных lockout → необходим recovery. Смена IP не сбрасывает счётчик аккаунта; успешный reset обнуляет ошибки/блокировки.
- Самостоятельная смена пароля требует текущий пароль и завершает все сессии. Platform support может управлять собственным профилем/паролем, но не изменять чужие данные/настройки платформы.

План:

1. Общие Zod DTO, роли/permissions; новые forward-only миграции только для purpose токена, outbox lease и блокировки bootstrap.
2. Внутренний users service с явными provisioning gates будущих business flows; нет публичной регистрации. Bootstrap первого администратора — локальная команда, активация по почте, без установки чужого пароля администратором.
3. Argon2id, blacklist/оценка слабых паролей, централизованная валидация.
4. MySQL — единственный источник сессий и статуса аккаунта; Redis — rate limits. HttpOnly/SameSite cookies, Secure в production, CSRF и Origin checks. Хеш случайного session token в MySQL.
5. Одноразовые hash-only verification/reset/activation tokens, транзакции и блокировки; email change подтверждается до замены адреса.
6. Централизованный SMTP outbox с зашифрованным payload и отдельным Worker. Локальный Mailpit без внешних писем, без raw tokens в логах/Redis.
7. Auth/profile REST, AuthProvider и защищённые маршруты; login, recovery, reset, email verification, activation, profile и смена пароля.
8. Тесты на отдельной БД/Redis/Mailpit, race/reuse/CSRF/RBAC и Docker/Nginx; документация и итоговый отчёт.
