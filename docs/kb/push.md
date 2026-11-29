# Пуши мобильного приложения (gram-mobile, FCM)

## На пальцах

Страница базы в WebView мобильного приложения регистрирует токен устройства (FCM) своей
сессией. Уведомление, которое ядро и так отправляет пользователям базы (`_m_notify` и вызовы
`Ws_notify` из кода), после ответа уходит пушем на устройства адресатов. Токен следует за
последним вошедшим: повторная регистрация переносит его на текущего пользователя, поэтому пуши
получает тот, кто последним вошёл в базу на устройстве.

```
мобильное приложение (WebView) ── POST /{db}/_push_token ──► реестр `_push_tokens`
index.php ── Ws_notify ──► Push_notify (буфер запроса)
         └─ shutdown: Push_flush ──► POST https://fcm.googleapis.com/v1/projects/<PROJECT>/messages:send
                                     (Bearer OAuth2, тело {"message": {...}})
```

## Справочник

### Регистрация токена (`include/push_tokens.php`)

- `POST /{db}/_push_token` (`_xsrf`): `token` (строка 20–1024 знака, печатные без пробелов),
  `platform` ∈ android|ios, `revoke=1` — отзыв. Гость и не-POST отклоняются (403/405).
  Ответ `{"ok":true}`; ошибки — JSON с кодом 400/403/405/500.
- Реестр — таблица `_push_tokens` в схеме приложения: одна строка на токен — база, user_id,
  логин, платформа, `created`. Повторная регистрация того же токена переносит его на текущие
  базу и пользователя. Сверх `PUSH_TOKENS_PER_USER` (10) устройств на пользователя — вытесняются
  самые старые. Запросы — через mysqli_query, не Exec_sql: токены не попадают в журнал базы.

### Отправка (`include/push.php`)

- Хук в `Ws_notify` (include/ws_push.php): каждое уведомление отдаётся в `Push_notify($to,
  $data, $db)` — буфер запроса. Хук до проверки `Ws_enabled`: пуши работают и без web-socket.
- После ответа `Push_flush` (shutdown) читает токены адресатов одним запросом
  (`SELECT … WHERE db=… AND login IN (…)`) и шлёт сообщение на **каждый токен**:
  `POST https://fcm.googleapis.com/v1/projects/<PROJECT>/messages:send`,
  заголовок `Authorization: Bearer <OAuth2>`,
  тело `{"message": {"token", "notification": {"title" = отправитель, "body" = текст},
  "android": {"priority": "HIGH"}, "data": {"link"}}}`.
- OAuth2: RS256-JWT по `INTEGRAM_FCM_CREDENTIALS_JSON` (JSON сервисного аккаунта) со scope
  `https://www.googleapis.com/auth/firebase.messaging` (`Push_jwt` — рецепт
  `getGoogleServiceAccountAccessToken`, index.php). Access-токен запрашивается один раз на
  запрос с пушами.
- Ответ FCM с `error.status = UNREGISTERED` (HTTP 404/410) — токен удаляется из реестра:
  приложение снесено или токен протух, свежий придёт при следующем входе.
- `Push_tokens_for_logins($db, $logins, $fetch)` и `Push_flush($send, $token_fn, $fetch)`
  принимают инъекции для тестов (образец `Ws_flush($send, $lookup)`).

Настройки (`include/connection.php`, переменные окружения):

| Константа | Переменная | Пример |
|---|---|---|
| `INTEGRAM_FCM_CREDENTIALS_JSON` | `INTEGRAM_FCM_CREDENTIALS_JSON` | `{"type":"service_account", …}` — весь JSON в значении |
| `INTEGRAM_FCM_PROJECT_ID` | `INTEGRAM_FCM_PROJECT_ID` | `my-project-abc123` |

Пустой любой из них — модуль молчит: уведомления уходят только через web-socket, как раньше.

### Мобильный клиент (gram-mobile)

Страница базы в WebView входит токеном сессии (`X-Authorization`), из него же берёт `_xsrf`
и регистрирует FCM-токен устройства: `POST /{db}/_push_token`. Отзыв — `revoke=1` при выходе.

### Выкладка

1. Firebase console → Project settings → Service accounts → создать приватный ключ
   (сервисный аккаунт Google с правом шлить в этот проект). Содержимое JSON — в
   `INTEGRAM_FCM_CREDENTIALS_JSON`, id проекта — в `INTEGRAM_FCM_PROJECT_ID`
   (окружение php-fpm или `include/connection.php` сервера).
2. Мобильному приложению — Server key не нужен: отправка идёт под сервисным аккаунтом.

Проверка: зарегистрировать токен из приложения, отправить уведомление через `_m_notify`,
пуш приходит на устройство; в журнале ядра ошибок нет.

## Грабли

- Симптом: пушей нет, ошибок в журнале тоже нет. Причина: не задан один из
  `INTEGRAM_FCM_CREDENTIALS_JSON` / `INTEGRAM_FCM_PROJECT_ID` — модуль молчит по дизайну.
  Фикс: задать оба (#5797).
- Симптом: токен пропал из реестра сам. Причина: FCM ответил UNREGISTERED — приложение снесено
  или токен протух; свежая регистрация появляется при следующем входе. Фикс не нужен (#5797).
- Симптом: php-тест модуля «не видит» заглушек mysqli_*. Причина: у `function_exists()` с
  неполным именем неймспейс не разворачивается (в отличие от вызовов) — заглушки в
  `namespace Test5797` для него невидимы; eval не наследует неймспейс файла. Фикс: модуль звать
  `mysqli_*` напрямую, тест — `eval("namespace ".__NAMESPACE__."; ?>".$src)` и заглушки в
  неймспейсе теста (#5797, `experiments/mobile-push-5797.test.php`).
