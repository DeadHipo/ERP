# Этап 0. Заморозка

Дата: 2026-11-24.

| Что | Значение |
|---|---|
| ERP, ветка `feature/fable-003` | `28a0d669fdd1dfb8a1a87e885af732619d08a9fb` |
| zero-erp, ветка `dev` | `82bf24955d65b6bc21f54db9fb50bcfb30c9f2e5` |
| DDL zero-erp (`prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script`) | 4 896 строк, 147 таблиц |
| sha256 DDL | `4dd513bb4fb8eaeecc29d521622ae0a601920c7d9c62fa5957796bc3c1a7a1ce` |
| Prisma zero-erp | 6.19.2 |
| PostgreSQL песочницы | 18.6 (контейнер `royalty-erp-postgres-1`); prod zero-erp — 16 |
| ClickHouse | 26.8 (контейнер `royalty-erp-clickhouse-1`) |

Копия DDL лежит вне репозитория: `data/mvp-load/integration-zero/2026-11-24/zero_ddl.sql`.
Рабочее дерево zero-erp на момент заморозки чистое.
