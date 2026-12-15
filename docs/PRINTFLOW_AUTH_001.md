# PRINTFLOW-AUTH-001 — authentication inventory and migration procedure

## Verified repository baseline

The starting branch was `codex/citadelle-profile` at `75f8de1`, clean in an isolated worktree. Before changes, backend unit tests passed 56/56 and frontend tests passed 44/44. `CITADELLE_DEPLOYMENT_RUNBOOK.md` and a prior Codex implementation report were not present in this checkout. `docs/CITADELLE_PROFILE.md`, the schema, Compose file, Dockerfile, environment example, CI workflow, and tests were reviewed. No live Render, Neon, Clerk, or Citadelle data was queried or changed.

## Authentication dependency inventory

| Boundary | Existing Clerk behavior | OIDC implementation |
| --- | --- | --- |
| Frontend boot and sign-in | `ClerkProvider`, `SignIn`, `AuthSync` | Separate session bootstrap and redirect to `/api/oidc/login`; no Clerk key in OIDC build |
| API session validation | `clerkMiddleware`, `getAuth` | Local opaque session cookie; SHA-256 token digest in PostgreSQL; active employee checked on each request |
| OIDC protocol | None | `openid-client` discovery, code grant, PKCE S256, state, nonce, verified ID token |
| Employee identity | `users.clerkUserId` and `organizations.clerkOrgId` | Explicit `auth_identities(issuer, subject) -> users.id`; legacy IDs retained for existing actor and organization references |
| Authorization | Local `User.role`, `customPermissions`, `authorize` | Same local permission checks; no OIDC role claim is trusted |
| Tenant boundary | Active Clerk org and subdomain match | Session resolves to the configured existing organization; local membership must match; other orgs denied |
| Signup and invites | Clerk organization creation and invite acceptance | Disabled for OIDC; administrator CLI creates or links employees |
| Team removal and role edits | Local update plus Clerk synchronization | Local update, socket disconnection, session revocation on removal; no Clerk API call |
| Sockets | Clerk JWT verification | Same-origin cookie and local session verification |
| Browser offline journal | Clerk identity token rechecked before replay | Server session identity rechecked before replay; no bearer token stored |
| Logout | Clerk SDK | Local session deleted; provider end-session URL used when discovery advertises one |

Clerk remains in the SaaS bundle and dependencies because SaaS still uses it. Clerk-specific signup, profile, webhook, and invitation code is not invoked by the OIDC profile. There is no mandatory Clerk credential in OIDC configuration. The frontend and backend flags must agree.

## Existing permission model

The backend permissions are defined in `backend/src/config/permissions.ts`. Orders: view/create/edit/delete/approve. Customers: view/create/edit/delete. Inventory: view/create/edit/delete/adjust. POS: view/create/approve. Products: view/create/edit/delete. Reports: view/export. Users: view/invite/edit/remove. Settings: view/edit. There are also organization, billing, image, dashboard, and catalog permissions. Roles are OWNER, ADMIN, MANAGER, STAFF, VIEWER; `customPermissions` can override most grants, except `organization:manage`.

No role grants were changed. STAFF does not receive `pos:view` or `pos:create` by default. An owner must explicitly grant those custom permissions to a POS operator if desired. Refund, void, and discount permissions are not distinct in the current permission list; review these business controls with the owner before adding or changing grants.

## Authentik reference setup

1. Keep Authentik reachable at the configured private issuer URL, proposed under `auth.adequatemedia.net`. Verify its discovery document advertises the exact issuer and JWKS URI. Do not hardcode the host into application source.
2. Create a confidential OIDC application/provider for PrintFlow. Enable Authorization Code Flow and PKCE S256. Register the exact HTTPS callback `<app-origin>/api/oidc/callback` and post-logout URL `<app-origin>/sign-in`. Restrict login to administrator-created employee accounts; disable public self-enrollment.
3. Configure backend `AUTH_PROVIDER=oidc`, issuer URL, client ID, secret, callback, logout redirect, and the existing business organization row ID. Set frontend build `VITE_DEPLOYMENT_PROFILE=citadelle` and `VITE_AUTH_PROVIDER=oidc`. The client secret is backend-only.
4. Apply the additive migration to a restored test database, then link one existing owner to the provider's exact `sub` claim. Verify owner login and permissions before linking the second employee. Do not infer `sub` from email.
5. Verify failed login for an Authentik user without a link, logout, session expiry, role removal, socket disconnect, order creation, payment recording, and audit attribution. Keep the Clerk profile available until these checks pass.

The app starts without reaching Authentik. New login requires the provider; existing local sessions can continue until their absolute eight-hour expiry. The OIDC library handles discovery/JWKS caching and standard issuer, audience, signature, expiration, state, nonce, and code-grant checks. Provider global logout requires an advertised end-session endpoint; local session revocation occurs regardless.

## Controlled identity linking

The CLI is an administrator operation on the app host with database access. It defaults to a dry run and requires `--apply yes` for a write. The current organization ID and exact existing user ID must be checked against a restored database first. `--email` is an additional operator confirmation, never an automatic link key. `--subject` must come from the identity provider's verified account details. Record the operator in infrastructure change logs.

```sh
cd backend
npm run auth:link-oidc -- --organization-id EXISTING_ORG_ID --user-id EXISTING_USER_ID --email owner@example.com --subject EXACT_OIDC_SUB --operator ADMIN_NAME
npm run auth:link-oidc -- --organization-id EXISTING_ORG_ID --user-id EXISTING_USER_ID --email owner@example.com --subject EXACT_OIDC_SUB --operator ADMIN_NAME --apply yes
```

For a newly approved employee, omit `--user-id` and supply `--first-name`, `--last-name`, and `--role STAFF`. The CLI creates the local employee and OIDC mapping atomically. This is not a public signup mechanism. Create the Authentik account first, obtain its exact subject, then run the dry run and apply command. Existing owner identity linking never changes the employee's role, email, or historical actor alias. The database enforces unique `(issuer, subject)` and one identity per user per issuer. Conflicts fail without relinking another employee.

## Database migration and recovery

Migration `20261214000000_oidc_identity_sessions` adds three tables and foreign keys. It has no data updates or deletes. Before using it with business data: capture a verified `pg_dump` or storage snapshot, object backups, configuration backup, and current schema/migration state; restore to an isolated PostgreSQL test instance; run `prisma migrate deploy`; compare row counts and key reports; test owner/employee login; rehearse a restore. The `auth_sessions` and `oidc_logins` tables contain short-lived records and need no historical migration, but the database backup should include `auth_identities`.

Recovery paths:

1. **Historical database accessible:** take a read-only copy or dump, restore it to the isolated private target, verify organization and employee IDs plus orders/payments/inventory/audit counts, migrate and link identities there. Do not modify the original source.
2. **Only a backup available:** restore the latest verified backup to an isolated target, record its recovery point and missing-data window, then perform the same checks. Restore object files separately and verify references.
3. **No historical data recoverable:** do not initialize a replacement business database until the owner explicitly authorizes losing historical continuity. A fresh database needs an approved organization and owner bootstrap procedure.

If migration validation fails, keep the original database untouched and restore the test target from backup. For an application rollback after migration, rebuild with the SaaS or Citadelle Clerk frontend flag and `AUTH_PROVIDER=clerk`, restore matching Clerk credentials, and leave the additive OIDC tables unused. Never delete or overwrite business records to roll back authentication.

## Verification status and limitations

The new unit tests cover no-Clerk production app import, state binding, same-origin write protection, denial of unlinked identities, authorized identity session creation, active staff authorization, and expired/inactive sessions. A frontend test checks that offline replay validates the current OIDC employee. Existing Citadelle transaction integration tests cover cash, card, split payments, quotas, and audit rows on isolated PostgreSQL.

Commands actually run in the feature worktree:

| Command/check | Result |
| --- | --- |
| `npm --prefix backend run test:unit -- --silent` | 12 suites, 63 tests passed |
| `npm --prefix frontend run test:run -- --silent` | 9 files, 45 tests passed |
| `npm --prefix backend run typecheck`, `lint`, `build` | passed |
| `npm --prefix frontend run typecheck`, `lint`, `build` | passed for default SaaS build |
| Vite production build with `VITE_DEPLOYMENT_PROFILE=citadelle`, `VITE_AUTH_PROVIDER=oidc`, no Clerk key | passed |
| Production Node import of `dist/app` with OIDC test configuration and no Clerk, Stripe, or Resend credentials | passed, no database connection or login attempted |
| `npx prisma validate` with isolated test URL | passed |
| `npx prisma migrate diff` from prior schema to current schema | only the three new auth tables, matching the checked-in migration SQL |
| `docker compose --env-file .env.citadelle.example -f compose.citadelle.yml config --no-env-resolution --quiet` | passed |
| `docker version` | Docker daemon unavailable |

The main implementation files are `backend/src/services/oidcAuth.ts`, `backend/src/middleware/auth.ts`, `backend/src/lib/socket.ts`, `backend/src/scripts/linkOidcIdentity.ts`, the Prisma schema and additive migration, `frontend/src/components/auth/OidcAuthSync.tsx`, the provider-specific route/layout components, `compose.citadelle.yml`, `.env.citadelle.example`, and `.github/workflows/deploy.yml`. Tests are `backend/src/tests/oidc-auth.unit.test.ts`, `backend/src/tests/citadelle-profile.unit.test.ts`, and `frontend/src/lib/browserIdentity.oidc.test.ts`.

The local machine did not have a running PostgreSQL or Docker daemon, so `npm run test:integration`, an actual migration on an isolated database, and a Docker build were not run locally. CI is configured with PostgreSQL 15 and both profile container builds. Full Authentik login, logout, external issuer/JWKS behavior, and business workflow testing require an infrastructure test instance. Existing local sessions remain valid until their eight-hour expiry if an account is disabled only in Authentik; deactivate the local PrintFlow employee to revoke access immediately. The dependency install reported 41 npm audit findings; they were not changed as part of this authentication task.

No production deployment, migration, identity link, or data movement has been run.
