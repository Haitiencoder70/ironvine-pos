# Citadelle deployment profile

PrintFlow remains one codebase. The default `saas` profile keeps the current public signup, Stripe subscription billing, trial and plan limits, tenant subdomains, and billing jobs. The `citadelle` profile is for one private business deployment.

## What changes in Citadelle

- `DEPLOYMENT_PROFILE=citadelle` disables Stripe billing APIs and webhooks, public organization signup, public order tracking, subscription write gates, trials, resource quotas, and subscription jobs. It does not require Stripe or Resend credentials.
- `CITADELLE_ORGANIZATION_ID` pins every authenticated request to one existing `organizations.id`. The verified Clerk session must belong to that row's `clerkOrgId`; active local membership and normal role permissions still apply. Other organization rows are inaccessible through the app. Invitation tokens for other organizations are rejected.
- Owner and authorized staff can still manage orders, customers, products, inventory, POS sales, reports, and team invitations. Cash, card, and split POS payments remain records of money collected externally. **PrintFlow does not charge a card or process a payment.** Activity logs still record sales and permission denials.
- The frontend build must set `VITE_DEPLOYMENT_PROFILE=citadelle`. It opens at the dashboard sign-in flow and hides signup, pricing, billing, trial, quota, and upgrade controls. The backend remains the security boundary.
- Existing plan and Stripe columns remain in the schema for future SaaS use. No migration deletes them and no Citadelle startup path calls Stripe for entitlement validation.

## Inputs and build

Copy `.env.citadelle.example` to `.env.citadelle` and replace placeholders with your private deployment values. Keep that file outside Git. Use the existing business organization's **database row ID** for `CITADELLE_ORGANIZATION_ID`, and confirm its `clerkOrgId` matches the Clerk organization used by staff. A mismatch fails closed with `ORG_MISMATCH`.

The example Compose file builds a Citadelle frontend and sets the backend profile. Supply the same env file to Compose for build interpolation:

```sh
docker compose --env-file .env.citadelle -f compose.citadelle.yml build
docker compose --env-file .env.citadelle -f compose.citadelle.yml up -d app
docker compose --env-file .env.citadelle -f compose.citadelle.yml ps
```

The app listens on port 3001 and the example publishes it only on the VM's loopback address. Put Traefik on the same host, or change the port binding to the VM's private service address and restrict access with OPNsense. Route HTTPS and WebSocket traffic to port 3001. `/health` reports database readiness. Set `FRONTEND_URL` and `CORS_ORIGINS` to the private HTTPS origin. Do not expose this app to a public DNS record while it depends on private network access controls.

## Database and storage

The initial Citadelle profile still uses Clerk for identity and S3-compatible object storage for uploads. `DATABASE_URL` can point to standard PostgreSQL; `DIRECT_URL` is used by Prisma migrations and should connect directly. Existing Neon, R2, and Clerk data is **not** copied or modified by enabling the profile. Moving those services locally is separate migration work.

Before a real database cutover, take and verify a database backup and object storage backup. Run pending migrations against a restored test database first. After checking the target and backup, run the explicit migration job once:

```sh
docker compose --env-file .env.citadelle -f compose.citadelle.yml --profile maintenance run --rm migrate
```

The app container does not run migrations at startup. Do not point this command at production until the migration and rollback plan has been reviewed with the infrastructure engineer.

Create staff through the existing owner invitation workflow. The API returns an invitation link even if optional Resend email delivery is unavailable. Configure the Clerk instance for invitation-only signups as an additional identity-provider control; the Citadelle app itself exposes no organization registration route and rejects users without matching organization membership.

## Verification

`backend/src/tests/citadelle-profile.unit.test.ts` checks production app import with no Stripe credentials, blocked signup/billing routes, organization binding, and an authorized staff permission path without quota checks. `backend/src/tests/citadelle-transactions.test.ts` uses an isolated PostgreSQL test database to record cash, externally collected card, and split sales after an expired trial and exhausted quota, then checks order and audit records. Existing SaaS billing tests still run under the default profile.

Run backend unit tests and typecheck, then integration tests against a disposable PostgreSQL database named with a `_test` suffix. The repository's integration setup refuses non-loopback or non-test database URLs. Run frontend typecheck, lint, and build with `VITE_DEPLOYMENT_PROFILE=citadelle` and a Clerk publishable key.

This profile removes **subscription** dependencies. Fresh Clerk sign-in and organization invitation acceptance still require Clerk connectivity; hosted R2 uploads still require network access until storage is moved locally. Full internet-outage operation needs a separate identity and storage migration with tested offline workflows.
