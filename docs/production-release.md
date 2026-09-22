# Production release runbook

Production deploys are intentionally separate from Git pushes. Disable Render's automatic Git deploy and protect the GitHub `production` environment with required reviewer approval.

Before the first release from an existing database, compare `prisma_migrations` with every directory in `backend/prisma/migrations`. Do not use `prisma migrate resolve` until a database backup exists and the actual schema has been compared to each migration. The CI test database replays the complete migration chain from empty PostgreSQL 15.

Configure the protected environment with `DIRECT_URL`, `DATABASE_URL`, Clerk and Stripe test/build values, both `S3_BUCKET` and private `S3_PRIVATE_BUCKET`, a separate versioned `BACKUP_BUCKET`, storage credentials, and `RENDER_DEPLOY_HOOK`. Design and order files require the private bucket.

For the first release with existing order images, take a verified backup and put the app in maintenance mode. After applying the new migration, run `npm --prefix backend run storage:migrate-private-images` to inspect the legacy keys. Set `LEGACY_PUBLIC_URL_BASE` if the old image URL prefix differs from the current public storage URL. Run `npm --prefix backend run storage:migrate-private-images -- --apply` with the direct database and both bucket credentials. The script verifies private copies, updates each database row, deletes the corresponding public objects, and checks that public access is gone. It can be rerun after a partial failure. Purge the old public image URLs from Cloudflare and verify they no longer load, then deploy the new application before leaving maintenance mode. Do not enable the automated production release workflow until this first migration and a restore drill are complete.

The release job runs a complete PostgreSQL and object-storage backup, applies migrations through the direct database connection, and only then calls the Render deploy hook. The runtime image never derives database URLs or migrates on startup. If backup or migration fails, deployment stops.

Before approving the production environment, build and run the Docker image in staging with real test-mode Clerk, Stripe, Resend, and separate R2 buckets. Walk through signup and invitation removal, checkout and webhook activation, a POS sale with a lost response and replay, shipment delivery, private design upload, and tracking-link revocation. Confirm the production image serves the PWA icons and marketing screenshots. Local unit and integration tests do not exercise those external accounts or the Render runtime.

Restore drills use an extracted backup directory and a disposable database whose name ends in `_restore_test`:

```sh
RESTORE_TEST_DATABASE_URL=postgresql://.../printflow_restore_test npm run backup:verify -- ./tmp/backups/<timestamp>
```

The verifier restores the database with `pg_restore` and checks every stored object's SHA-256 digest. Keep bucket versioning and lifecycle retention enabled, and run a restore drill after storage or schema changes and at least monthly.
