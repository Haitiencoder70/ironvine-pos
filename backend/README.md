# Backend API Service

The data access layer powering the T-Shirt POS ecosystem. It features robust typing leveraging Zod to Prisma end-to-end integration, event-driven webhooks mapping to third-party services (Clerk, Stripe, Resend) and Socket.IO for real-time mutation broad-casting.

## Execution Requirements

- Node.js >= 22
- PostgreSQL runtime

## Essential Commands

- `npm run dev`: Launch the server utilizing hot-reload `tsx`.
- `npm run build`: Compile via TS down to standard JS into the `dist/` block.
- `npm run start`: Boot up the unified standard server from `dist/` explicitly enforcing the production topology.
- `npm run lint` & `npm run typecheck`: Standard checks.
- `npm run db:migrate:dev -- --name <migration_name>`: Creates and applies a forward-only migration during local schema development.
- `npm run db:migrate`: Applies committed migrations (the script uses `prisma migrate deploy`).
- `npx prisma migrate deploy`: Applies committed migrations in staging and production.
- `npm run db:seed`: Load critical default structures mapping organizational defaults to Clerk boundaries.

Do not use `prisma db push` for shared, staging, or production databases. Every schema change must be represented by a committed, forward-only migration so a fresh database and an upgraded database reach the same schema.

## Migration verification

Before committing a schema change, use a brand-new disposable PostgreSQL database and run:

Bash:

```bash
npx prisma migrate deploy
npx prisma validate
npx prisma generate
npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --exit-code
```

PowerShell:

```powershell
npx prisma migrate diff --from-url "$env:DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --exit-code
```

The final command must report no difference. Commit the generated migration directory together with `schema.prisma`.

## One-time Neon reconciliation

Migration `20260728000000_reconcile_schema_after_db_push` repairs history after earlier `db push` usage. Before changing migration state, create a Neon backup or restore point and compare the existing database read-only:

Bash:

```bash
npx prisma migrate diff --from-url "$DIRECT_URL" --to-schema-datamodel prisma/schema.prisma --exit-code
```

PowerShell:

```powershell
npx prisma migrate diff --from-url "$env:DIRECT_URL" --to-schema-datamodel prisma/schema.prisma --exit-code
```

Only when that command reports no difference should an operator record the already-present schema objects without executing the migration SQL:

```bash
npx prisma migrate resolve --applied 20260728000000_reconcile_schema_after_db_push
```

If the diff is not empty, do not resolve or blindly deploy the migration. Review the drift and prepare a state-specific deployment plan first.

## Production Flags

When deployed, this server spins up:
- `compression` logic reducing outgoing sizes mapping to JSON APIs.
- Strict Rate-limiting against abusive endpoints.
- `helmet` ensuring CSP and cross-origin standards hold strong context boundaries.
- Graceful shutdown workflows blocking SIGTERM processes until background processes empty their connection pooling effectively.
