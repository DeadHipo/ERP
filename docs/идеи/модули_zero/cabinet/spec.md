# cabinet — спецификация для агента

Код читался в `0to8/zero-erp` на голове `53e11f86` (ветка `feature/erp-balance`, от `main`). Пути без префикса —
от `apps/backend/src/`. Строки указаны по этой голове. Прод не читался; счётчиков строк таблиц нет (базы не трогались).

## 1. Состав

| Часть | Файлы | Строк |
|---|---|---|
| Кабинет (артист) | `cabinet/*` (module, controller, auth, catalog, profile, password-reset, rate-limit, jwt strategy/guard, participant guard, config) | 1 687 со спеками |
| Доступы (сотрудник) | `cabinet-access/*` (controller, service, credentials) | 929 со спеками |
| Права сотрудников → dataware | `entitlement/*` (outbox, projector, worker) | 570 со спеками |
| MCP реестра экранов | `packages/cabinet-mcp/src/{stdio,http,tools}.ts` | ~130 |
| Фронт кабинета | `apps/frontend/src/features/cabinet/**` (~110 файлов) | 14 321 |
| Фронт доступов | `apps/frontend/src/features/settings/cabinet-access/cabinet-access-page.tsx` | 450 |
| Стенд | `docker-compose.cabinet-local.yml` (PG 16 `25434`, Redis `16381`), `scripts/cabinet-local/README.md` | — |
| Задачи | `docs/tasks/01_artist_cabinet_delivery/` (OPEN, развилки без решения), `docs/tasks/08_artist_card_pages/` (карточка артиста **сотрудника**, к кабинету не относится; см. `../participants/`) | — |

## 2. HTTP

Глобальный префикс бэкенда `/api`. Все маршруты кабинета отвечают 404, пока `CABINET_ENABLED` не `true`/`1`
(`cabinet/cabinet.controller.ts:58-62`, `cabinet-config.ts:6-9`). По комментарию `scripts/dev/overrides.env:196` на
проде кабинет включён и есть демо-учётная запись.

**Кабинет** (`cabinet/cabinet.controller.ts`, `@Controller('cabinet')`), авторизация — Bearer-токен кабинета
(`CabinetJwtAuthGuard`, стратегия `jwt-cabinet`), выбор псевдонима — заголовок `x-cabinet-participant-id` (`CABINET_PARTICIPANT_HEADER`)
(`CabinetParticipantGuard`):

| Метод и путь | Гарды | Сервис |
|---|---|---|
| `POST /cabinet/auth/login` | — | `CabinetAuthService.login` |
| `POST /cabinet/auth/password-reset/request` | — | `CabinetPasswordResetService.request` |
| `POST /cabinet/auth/password-reset/complete` | — | `…complete` |
| `GET /cabinet/participants` | JWT | `listParticipants` |
| `GET /cabinet/me` | JWT + participant | `getMe` (учётка, псевдоним, лейблы) |
| `GET /cabinet/catalog` | JWT + participant | `CabinetCatalogService.listCatalog` |
| `GET /cabinet/profile`, `PATCH /cabinet/profile` | JWT + participant | `CabinetProfileService` → `PerformerProfileService` |
| `GET`/`PUT /cabinet/profile/attributes/:attributeName` | JWT + participant | закрытые поля (`readSecret`/`writeSecret`) |
| `GET`/`POST /cabinet/payment-methods?labelId=`, `PATCH /cabinet/payment-methods/:pmId?labelId=` | JWT + participant | `ParticipantPaymentMethodsService` |

**Доступы** (`cabinet-access/cabinet-access.controller.ts`, `@Controller('cabinet-access')`, staff JWT +
`PoliciesGuard`, чтение `read CabinetAccount`, запись `manage CabinetAccount`):
`GET /cabinet-access/diagnostics` (суперадмин), `GET /cabinet-access?type=` (по умолчанию `artist`),
`POST /cabinet-access/provision {participantIds}`, `POST /cabinet-access/attach {accountId, participantId}`,
`DELETE /cabinet-access/:accountId/participants/:participantId`, `POST /cabinet-access/:id/regenerate-password`,
`POST /cabinet-access/:id/rename-login`, `PATCH /cabinet-access/:id {email?, isActive?, defaultParticipantId?}`,
`DELETE /cabinet-access/:id` (суперадмин + manage).

Права сотрудников: `common/casl/casl-ability.factory.ts:408-415` (`cabinet_access.view` → read, `cabinet_access.manage`
→ manage), суперадмин и владелец лейбла — `manage` (`:592-593`, `:725-726`).

**Фронт:** `apps/frontend/src/App.tsx:206-219` — `/cabinet/login`, `/cabinet/reset-password`, `/cabinet`
(`CabinetAuthGuard` → `CabinetLayout`), `/dev/cabinet-artist-hero` (только dev), `settings/cabinet-access`
(`RoleRoute permission="cabinet_access.view"`, `App.tsx:526-529`).

## 3. Модель данных (`apps/backend/prisma/schema.prisma`)

- `CabinetAccount` (`cabinet_accounts`, `:6712`): `username` unique, `email` unique nullable, `passwordHash`,
  `isActive`, `isDemo`, `credentialsIssuedAt`, `lastLoginAt`. Нет компании и лейбла: учётка глобальная.
- `CabinetAccountParticipant` (`cabinet_account_participants`, `:6732`): `(accountId, participantId)` unique,
  `isDefault`; каскад при удалении учётки или участника.
- `CabinetAccountEvent` (`cabinet_account_events`, `:6746`): `eventType` ∈ issued, participant_attached,
  participant_detached, password_regenerated, password_reset_requested, password_reset_completed, login_renamed,
  email_changed, activated, deactivated, login_succeeded, login_failed, participant_denied; `actorId`, `metadata`.
- `CabinetPasswordResetToken` (`:6762`): `tokenHash` (sha256) unique, `expiresAt`.
- Чужие таблицы, которые кабинет пишет: `PerformerAttributeAccess` (`:1705`, журнал чтения/записи закрытых полей,
  `cabinetAccountId`), `performer_sensitive_attributes` (шифротекст), `ParticipantPaymentMethod` (`:1596`, банковские
  поля, в т. ч. `bank_account_cipher`, `bank_routing_cipher`). Читает: `participant`, `participant_aliases`,
  `participant_labels`, `track_participants`, `splits`/`split_participants`, `tracks`, `release_tracks`, `contract_works`,
  `believe_release_erp_links`; dataware `viberate_tracks`, `viberate_daily_stats`.
- `EntitlementOutbox` (`entitlement_outbox`, `:7423`): `(aggregateKey, version)` unique; пишет `labels.service.ts`
  и `user-labels.service.ts`; проектор пишет dataware `managers`, `manager_labels(_shadow)`, `labels`.

Инварианты: у учётки с псевдонимами ровно один `isDefault` — **не** ограничение БД, проверяется только диагностикой
(`cabinet-access.service.ts:476-492`, блокер `default_invariant_violations`). Один участник — максимум одна учётка
при выдаче (`provision` → 409, `:117-120`), но `attach` позволяет второй учётке взять того же участника (проверяется
только пара, `:212`).

## 4. Бизнес-правила и краевые случаи

- Вход: логин приводится к нижнему регистру; «@» — поиск по e-mail, иначе по `username`
  (`cabinet-auth.service.ts:30-36`); неизвестный логин сверяется с `DUMMY_PASSWORD_HASH` (`:38`); один ответ 401 для
  неизвестного, выключенного и неверного пароля (`:41-50`); событие `login_failed` пишется только для известной учётки.
- Токен: `{ sub, kind: CABINET_TOKEN_KIND }`, срок `CABINET_JWT_EXPIRES_IN` (по умолчанию `1d`) (`:66-71`). Сессий
  нет: стратегия на каждом запросе перечитывает только `isActive` (`cabinet-jwt.strategy.ts:27-39`). **Новый пароль
  (`regeneratePassword`, сброс) старые токены не отзывает** — живут до истечения срока.
- Секрет: `CABINET_JWT_SECRET` ≥ 24 символов и не равен `JWT_SECRET` сотрудников, иначе старт падает
  (`cabinet-config.ts:11-19`, `cabinet.module.ts:51-53`).
- Лимит попыток: по логину и по IP, 8 за 300 с по умолчанию (`cabinet-config.ts:21-29`), Redis `INCR/EXPIRE`;
  **при ошибке Redis лимит пропускает** (`cabinet-rate-limit.service.ts:33-36`).
- Выбор псевдонима: запрошенный в заголовке, если он среди привязанных; иначе единственный / единственный
  `isDefault` / первый по дате (`cabinet-participant.guard.ts:46-92`). Отказ — 403 и событие `participant_denied`.
- **Демо-учётка** (`isDemo`) видит всех участников компании своего первого участника (`cabinet-participant.guard.ts:58-73`;
  список — только `artist`/`featured_artist`, `cabinet-auth.service.ts:82-100`).
- Сброс пароля: ответ всегда `{sent:true}` (нет учётки, нет e-mail, выключена — молча, `cabinet-password-reset.service.ts:29-32`);
  старые токены удаляются, новый — 32 байта, хранится sha256, TTL `PASSWORD_RESET_TOKEN_TTL_MINUTES` (60); ссылка
  `FRONTEND_URL/cabinet/reset-password?token=`; без `MAIL_ENABLED` письмо не уходит, токен остаётся (`:50-59`).
- Каталог (`cabinet-catalog.service.ts`): треки = кредит участника ∪ треки, где он в сплите, действующем на сегодня
  (`:30-52`); доля — из последней версии действующего сплита (`:86-97`, `:115`); `status = bought_out`, если сплит
  есть и доля ≤ 0 (`:136`); **`totalArtistIncome: 0` и `artistIncome: 0` всегда** (`:137`, `:318`); договоры — где
  участник сторона договора или назван в работе (`:154-197`); ошибка dataware глушится, стримы пустые (`:324-329`).
  Доля — `Number(...)` (плавающая точка).
- Профиль: закрытые поля только из белого списка `isPerformerSensitiveAttribute`, шифрование
  `encryptPerformerAttribute`, оптимистичная версия, каждое чтение и запись — строка `performer_attribute_access`
  (`performers/performer-profile.service.ts:107-224`). Нужен ключ шифрования исполнителей (иначе 400).
- Выплаты: только по лейблу, где участник состоит (`cabinet-profile.service.ts:92-97`); из ответа убираются
  `deactivatedById/By` (`:100-106`).
- Выдача доступа (`cabinet-access.service.ts:99-198`): участник приводится к каноническому (после слияния,
  `resolveCanonicalParticipantId`); логин = транслит ника (`cabinet-credentials.ts:3-43`), при занятости `-1`,
  `-2`…, после 50 — случайный хвост; пароль 16 символов без похожих букв (`:45-52`); пароль **возвращается
  сотруднику открытым текстом один раз**, хранится только хэш. Сотрудник не суперадмин видит только участников своей
  компании (`companyScope`, `:494-524`).
- Отвязать последнего участника нельзя — 400 (`:245`). Удаление учётки — жёсткое, каскадом события и токены (`:368-374`).
- Хэш пароля: `auth/password-hash.ts` — `scrypt(password, salt=<hex-строка 32 символа>, 64)`, параметры node по
  умолчанию (N=16384, r=8, p=1), формат `<salt hex>:<hash hex>`, сравнение строк (не constant-time).
- Фронт: `features/cabinet/artist-cabinet-context.tsx:69-78` строит всё из `projectIsolatedCabinet` (встроенный
  набор `isolated/fixture.ts`, вымышленный участник с постоянным id); живые только каталог (`:86-90`), контракты из
  каталога (`:143-146`) и профиль/выплаты (`api/cabinet-profile.ts`). Сводка, выплаты, транзакции, статистика,
  отчёты, паблишинг, промо — демо. Чат с менеджером — `localStorage` (`hooks/use-manager-thread.ts:31-32`) с
  автоответом через 900 мс.

## 5. Секреты, внешние вызовы, побочные эффекты

Переменные (только имена): `CABINET_ENABLED`, `CABINET_JWT_SECRET`, `CABINET_JWT_EXPIRES_IN`,
`CABINET_LOGIN_MAX_ATTEMPTS`, `CABINET_LOGIN_WINDOW_SECONDS`, `PASSWORD_RESET_TOKEN_TTL_MINUTES`, `FRONTEND_URL`,
`MAIL_ENABLED`, `SMTP_*` (модуль `mail`, см. `../support/spec.md` §5), `JWT_SECRET` (сравнение), ключ шифрования
исполнителей (модуль `performers`), `CABINET_DEMO_PASSWORD` (сид), `ENTITLEMENT_PROJECTOR_DISABLED`,
`ENTITLEMENT_PROJECTOR_AUTHORITATIVE`. Эффекты: письмо сброса; пресайн S3 (аватары, обложки); запись в dataware
(только `entitlement`). Ни Telegram, ни Google.

## 6. Что уже есть в нашей ERP

| zero-erp | ERP | Разница |
|---|---|---|
| Учётка артиста, свой токен | `auth.users` + `auth.memberships` (роль только `org_admin`/`label_manager`, CHECK в `migrations/postgres/0017_roles.sql`), `src/auth/abilities.ts` (`PrincipalKind` без артиста, D-171) | **Роли артиста нет.** Сессии у нас отзываемые (`auth.sessions`), у zero — нет |
| Участник | псевдоним `owners.artists`; карта `links.zero_participant` (0044, D-302) участник → псевдоним | у нас деньги по псевдониму, владелец — юр. сторона |
| Деньги артиста | `GET /artists/:id/balance` (`facade` `artistBalance`), `GET /zero/participants/:id/balance[?detail=1]` (D-304, D-307: позиция, к выплате, ожидание с причинами, треки, паблишинг, операции, авансы, реклама) | у zero в кабинете денег нет |
| Каталог артиста | `GET /tracks/catalog`, `GET /splits`, страница `pages/artists/ArtistPage.tsx` (вкладки, `ArtistBalanceTab.tsx`) | Viberate-стримов и обложек у нас нет |
| Способы выплаты | `settlements.payees` (0021, D-176): канал `tipalti/easystaff/other`, `payee_ref`, на **владельца** | у нас без банковских реквизитов — сознательно |
| Профиль исполнителя | нет (персональные данные не храним) | — |
| Журнал учётки | `audit.actions` (D-140, D-150) — только записи API сотрудников | входы у нас аудита не дают |
| Почта | нет | — |
| Права на лейбл → боты | нет | — |

`Viewer` фасада (`src/facade/viewer.ts`) знает только «все лейблы» и «свои лейблы»; псевдонима как границы нет.

## 7. Открытые вопросы владельцу

1. Нужен ли кабинет артиста до запуска ERP как основной системы, или достаточно карточки артиста у сотрудника (D-307)?
2. Какие деньги видит артист: позиция, «к выплате», ожидание с причинами, начисления по трекам и месяцам, операции?
   Видит ли причины ожидания (они раскрывают внутреннюю кухню: «нет документа», «нет сплита»)?
3. Учётка = псевдоним или = владелец (юр. лицо с несколькими псевдонимами)? В zero — набор участников.
4. Сколько учёток реально выдано и сколько входили (диагностика `GET /cabinet-access/diagnostics` даёт счётчики)?
   Переносим учётки с паролями или выдаём заново?
5. Способы выплаты и профиль (паспорт и т. п.): оставляем в zero-erp / кассе или нужны в ERP?
6. Демо-учётка (видит всю компанию) — нужна ли у нас?
7. Сброс пароля по почте: есть ли SMTP, который ERP может использовать?
8. После выключения кабинета zero артист теряет самоправку профиля и способов выплаты (реквизиты). Кто их правит
   дальше (сотрудник в zero, касса, ERP позже — `../finance-ops/`)? Без ответа переключение не делаем.
9. В zero артист входит и по e-mail; у нас логин `^[a-z0-9._-]{3,64}$`. Ждём e-mail-логина из `../platform/` или
   сообщаем артистам логин?

## 8. Ограничения выгрузки (для плана)

- `GET /cabinet-access` отдаёт по участнику одну учётку (`isDefault` или первую) и `accountCount`
  (`cabinet-access.service.ts:38-98`); вторая учётка участника (`attach`, `:200-228`) и `isDefault` пары не видны.
- Фильтр `type` по умолчанию `artist` (`cabinet-access.controller.ts:47-56`): участники других типов выпадают, если
  не запросить каждый тип.
- Учётки глобальные; суперадмин видит все компании (`companyScope`, `:494-497`).
- Хэшей паролей API не отдаёт. Заморозить выдачу правом нельзя: суперадмин и владелец лейбла всегда `manage`.
