# Форк: Postgres, S3, OIDC

Форк `aranticlabs/bugpin` с тремя плагинами. Каждый включается переменными окружения;
без них сервер ведёт себя ровно как апстрим.

С `DATABASE_URL` + `S3_BUCKET` + `SECRET_KEY` сервер ничего не пишет на диск: `DATA_DIR` не
создаётся, том не нужен.

| Плагин   | Код                                        | Включается     |
| -------- | ------------------------------------------ | -------------- |
| Postgres | `src/server/fork/postgres/`                | `DATABASE_URL` |
| S3       | `src/server/fork/s3/`                      | `S3_BUCKET`    |
| OIDC     | `src/server/fork/oidc/`, `src/admin/fork/` | `OIDC_ISSUER`  |

## Переменные окружения

Описаны и валидируются в `src/server/fork/config.ts`; неверная конфигурация останавливает старт.

**Postgres**

- `DATABASE_URL=postgres://user:pass@host:5432/bugpin` — вместо SQLite. Схема создаётся и
  мигрируется при старте. Без S3 медиа и аватары по-прежнему пишутся в `DATA_DIR`.
- TLS задаётся в самом URL: `?sslmode=verify-full&sslrootcert=/certs/pg-ca.crt`, где
  `sslrootcert` — путь к CA-сертификату сервера внутри контейнера (смонтируйте файл или
  secret, читаемый пользователем `bun`). Без `sslmode` соединение идёт **без шифрования**,
  даже если сервер поддерживает TLS. `sslmode=require` шифрует, но не проверяет сертификат.
  Для сертификата от публичного CA достаточно `sslmode=verify-full`. URL используют пул,
  поток синхронных запросов и импорт из SQLite.
- Пул настраивается в том же URL: `max` — размер пула (по умолчанию 10), `idle_timeout` —
  через сколько секунд закрывать простаивающее соединение (по умолчанию никогда). Процесс
  держит до `max` + 1 соединений: пул и одно соединение потока синхронных запросов. Если у
  пользователя БД есть лимит соединений, `max` должен быть меньше него, иначе поток
  синхронных запросов не подключится, когда пул займёт весь лимит. Пример для лимита 10:
  `?max=8&idle_timeout=30`.
- `SECRET_KEY` (≥ 32 символов) — секрет инстанции вместо файла `DATA_DIR/.secret`; им
  шифруются сохранённые секреты (2FA, токены интеграций). Обязателен при `DATABASE_URL` +
  `S3_BUCKET`. При переезде возьмите содержимое старого `.secret`: с другим ключом 2FA и
  интеграции перестанут расшифровываться.

**S3** (AWS, Yandex Object Storage, MinIO, SeaweedFS и др.)

- `S3_BUCKET` (обязательно), `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`
- `S3_VIRTUAL_HOSTED_STYLE=true` — адреса вида `bucket.host`; по умолчанию path-style.

При старте проверяется доступ к бакету (ошибка — сервер не стартует). В S3 попадают
скриншоты, видео и вложения отчётов (`screenshot/…`, `attachment/…`) и аватары
(`avatars/<userId>/…`). Медиа отчётов, сохранённые локально до включения S3, остаются на
диске и продолжают отдаваться; старые локальные аватары — нет, пользователю нужно загрузить
аватар заново. Кастомный брендинг — функция EE, в форке не используется.

**OIDC**

- `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` (без секрета — публичный клиент с PKCE)
- `OIDC_REDIRECT_URI` — по умолчанию `<App URL из настроек>/api/auth/oidc/callback`;
  этот адрес нужно зарегистрировать у провайдера.
- `OIDC_SCOPES` (по умолчанию `openid email profile`), `OIDC_BUTTON_LABEL`
- `OIDC_REQUIRE_VERIFIED_EMAIL=false` — только для провайдеров, которые не присылают
  `email_verified` и сами владеют всеми адресами (иначе это захват чужого аккаунта).
- `OIDC_ONLY=true` — пароль и passkey отключены для всех, кроме `ADMIN_EMAIL`
  (аварийный вход; ссылка «Administrator sign-in with password» на странице логина).

- `OIDC_ROLES_CLAIM` — путь к списку ролей в токене, например `resource_access.bugpin.roles`
  (клиентские роли Keycloak клиента `bugpin`). Включает автосоздание и синхронизацию ролей,
  см. ниже.

Поведение:

- Аккаунт выбирается по email, подтверждённому провайдером. Имя обновляется из провайдера
  при каждом входе (`name`, иначе `given_name` + `family_name`, иначе `preferred_username`).
- **Без `OIDC_ROLES_CLAIM`** войти может только уже существующий пользователь BugPin
  (заведённый или приглашённый админом). Вход через SSO принимает ожидающее приглашение:
  аккаунт активируется без локального пароля, ссылка из письма перестаёт работать.
- **С `OIDC_ROLES_CLAIM`** доступ решает провайдер: нужна роль `admin`, `editor` или
  `viewer` (при нескольких — старшая). Аккаунт создаётся при первом входе, роль
  обновляется при каждом; без роли — отказ, даже если аккаунт есть. Роль, изменённая в
  BugPin, перезапишется при следующем входе. Отключённый в BugPin пользователь остаётся
  отключённым. `ADMIN_EMAIL` (аварийный админ) роль не нужна и не меняется. Роли ищутся в
  userinfo, ID token и access token (Keycloak кладёт клиентские роли в access token).
- Пользователи появляются в списке Users только после первого входа: список из провайдера
  BugPin не запрашивает.

Keycloak: в клиенте `bugpin` → Roles создайте роли `admin`, `editor`, `viewer` и назначьте
их пользователям или группам; `OIDC_ROLES_CLAIM=resource_access.bugpin.roles`. MFA —
на стороне провайдера, встроенная 2FA BugPin при входе через SSO не запрашивается.

## Где форк трогает апстрим

Весь код форка — в `src/server/fork/`, `src/admin/fork/`, `tests/fork/`, `src/admin/tests/fork/`, `docs/fork.md`.
В апстримных файлах только точечные вставки (помечены `// fork`), их и придётся смотреть
при конфликтах ребейза:

| Файл                                                               | Что                                                                         |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `src/server/database/database.ts`                                  | 5 хуков `getExternalDatabase()` в жизненном цикле БД                        |
| `src/server/config.ts`                                             | `SECRET_KEY` из окружения вместо `.secret`                                  |
| `src/server/storage/files.ts`, `src/server/routes/api/users.ts`    | хуки `getAvatarStore()`: аватары в S3                                       |
| `src/server/database/repositories/*.repo.ts`                       | `export` у приватных мапперов/типов строк (ничего больше)                   |
| `src/server/index.ts`                                              | `import './fork/register.js'`, `initForkPlugins()`, `await closeDatabase()` |
| `src/server/scripts/reset-*.ts`                                    | `import '../fork/register.js'`                                              |
| `src/server/routes/index.ts`                                       | монтирование роутов плагинов                                                |
| `src/server/routes/api/auth.ts`                                    | вынесен и экспортирован `setSessionCookie()`                                |
| `src/server/services/auth.service.ts`                              | экспорт `createSessionForUser`, проверка `localLoginAllowed`                |
| `src/admin/pages/Login.tsx`                                        | обёртка `<SsoLogin>` вокруг формы                                           |
| `src/admin/pages/workspace/Reports.tsx`                            | переключатель «List/Board», `<ReportsBoard>`, скрытие списка в режиме доски |
| локаль `ru`: `shared/types.ts`, `i18n/*`, списки языков в админке  | строки `ru` с `// fork`; переводы — новые файлы `ru.ts`                     |
| `package.json`, `src/server/package.json`, `knip.json`, `bun.lock` | скрипты тестов, `openid-client`                                             |

## Ребейз на новый апстрим

```bash
git fetch upstream
git rebase upstream/main          # конфликты — только в файлах из таблицы выше
bun install
bun run typecheck                 # 1
bun run test:server               # 2
bun run test:fork:postgres        # 3 (нужен Postgres, см. ниже)
bun run test:fork                 # 4 (S3-тест — при TEST_S3_ENDPOINT)
```

Что значит падение и что делать:

- **typecheck в `fork/postgres/repositories/*`** — апстрим добавил или изменил метод
  репозитория. Каждая PG-реализация типизирована как `typeof <upstreamRepo>`; портируйте
  метод с SQLite-версии (SQL почти без изменений, `?`-плейсхолдеры, `await pg.get/all/run`).
- **`ports every upstream SQLite migration`** — в `src/server/database/migrations/` появилась
  новая миграция. Добавьте в `fork/postgres/schema.ts` миграцию с тем же изменением в
  синтаксисе Postgres и внесите файл в `UPSTREAM_MIGRATIONS_COVERED`.
- **`same tables, columns…`** — схема Postgres разошлась с SQLite (тест покажет колонку).
- **`reads settings exactly like…`** — апстрим поменял сборку настроек в
  `settingsRepo.getAll()`; перенесите изменение в `fork/postgres/repositories/settings.ts`.
- **апстримные `tests/server/repositories.test.ts` и др. под Postgres** — поведение PG-порта
  отличается от SQLite; эти тесты апстрима идут на Postgres без изменений.
- **`tests/fork/oidc.test.ts`** — сломалась сессия/логин в `auth.service.ts` или `auth.ts`.

## Образ

`.github/workflows/fork-image.yml` собирает образ только по тегам `fork-*`: прогоняет
typecheck и тесты форка (с Postgres) и публикует `ghcr.io/<owner>/bugpin:<версия>` и `:latest`.

```bash
git tag -a fork-1.3.1-2 -m "…" && git push origin fork-1.3.1-2   # -> :1.3.1-2
```

Версия — `<версия апстрима>-<номер сборки форка>`. Теги `v*.*.*` не ставьте: на них
завязаны релизные workflow апстрима (в форке отключены через `gh workflow disable`, как и
CI апстрима, которому нужен EE).

## Локальное окружение для тестов

```bash
podman run -d --name bugpin-pg -p 55432:5432 \
  -e POSTGRES_USER=bugpin -e POSTGRES_PASSWORD=bugpin -e POSTGRES_DB=bugpin postgres:17-alpine
podman run -d --name bugpin-s3 -p 58333:8333 \
  -e AWS_ACCESS_KEY_ID=bugpin -e AWS_SECRET_ACCESS_KEY=bugpin-secret chrislusf/seaweedfs mini -dir=/data

bun run test:fork:postgres                                   # TEST_DATABASE_URL — переопределить
TEST_S3_ENDPOINT=http://localhost:58333 bun run test:fork
```

`test:fork:postgres` пересоздаёт схему `public` в базе `bugpin_test` — не направляйте его
на рабочую базу.

## Переход с SQLite на Postgres

1. Обновите SQLite-инсталляцию до этой версии форка и запустите её один раз (миграции).
2. Остановите BugPin, сделайте копию `bugpin.db`.
3. Создайте пустую базу Postgres и импортируйте:
   ```bash
   DATABASE_URL=postgres://… bun run src/server/fork/postgres/import-sqlite.ts /data/bugpin.db
   ```
   Импорт идёт одной транзакцией, отказывается писать в непустую базу и сверяет число строк.
4. Запустите BugPin с `DATABASE_URL`, `SECRET_KEY` = содержимое `DATA_DIR/.secret` и тем же
   `DATA_DIR` (медиа, загруженные до S3, читаются оттуда).

## Ограничения

- **Одна инстанция.** Rate limit, кэш настроек и очередь синхронизации живут в памяти
  процесса; два сервера на одной базе Postgres работать будут, но лимиты и кэш у каждого свои.
- Три апстримных метода синхронны намеренно (квота видео проверяет и резервирует без
  уступки event loop). На Postgres они выполняются через воркер с блокирующим ожиданием
  (`fork/postgres/sync-query.ts`, ~0,3 мс, таймаут 10 с).
- Поиск отчётов на Postgres — `websearch_to_tsquery('simple', …)`: целые слова, без
  синтаксиса FTS5 (`foo*`, `NEAR`).
- Отключение пользователя у провайдера не завершает уже открытые сессии BugPin (живут
  «Session max age» из настроек); отключайте и в BugPin.
- `scripts/repair-github-links.ts` работает только с SQLite. Перенос старых локальных медиа
  в S3 (`migrate-to-s3`) — функция EE, в форке не реализован.

## Лицензия

Сервер и админка — AGPL-3.0: модификации разрешены, но пользователям, которые работают с
изменённым сервером по сети, нужно давать возможность получить его исходники (§13).
Плагины форка — собственная реализация; код `ee/` (проприетарный) не используется.
Имя и логотип BugPin — товарный знак: распространять изменённую версию под этим именем нельзя
(`legal/TRADEMARK.md`).
