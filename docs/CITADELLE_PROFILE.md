# Citadelle deployment profile

PrintFlow remains one codebase. SaaS is the default and retains Clerk, Stripe subscriptions, public organization signup, and multiple tenants. Citadelle pins all access to one existing business organization and disables subscription billing, trials, quotas, public signup, and public tracking.

## Authentication

Set `DEPLOYMENT_PROFILE=citadelle` and `AUTH_PROVIDER=oidc` to use a self-hosted standards-compliant OIDC provider such as Authentik. Clerk credentials and availability are unnecessary in that mode. `AUTH_PROVIDER=clerk` remains available for a staged cutover. Match the frontend build with `VITE_DEPLOYMENT_PROFILE=citadelle` and `VITE_AUTH_PROVIDER=oidc`.

The OIDC backend uses Authorization Code Flow with PKCE, state, nonce, and verified ID tokens through `openid-client`. Browser sessions use an opaque HttpOnly, Secure in production, SameSite=Lax cookie. The server stores only a token hash, checks local active membership for every request, and expires sessions after eight hours. State-changing API calls require the exact frontend Origin. Socket connections require a same-origin valid session. The OIDC client secret never enters frontend code.

An Authentik account without an explicit `(issuer, subject)` link to an active employee is denied. PrintFlow still determines local roles, custom permissions, tenant access, and audit attribution. No email claim automatically links an account. Onboard employees through the administrator CLI documented in [PRINTFLOW_AUTH_001.md](PRINTFLOW_AUTH_001.md). Existing `clerkUserId` and `clerkOrgId` values remain as durable aliases so historical records are not rewritten.

## Deployment inputs

Copy `.env.citadelle.example` to `.env.citadelle` outside Git. Set `CITADELLE_ORGANIZATION_ID` to the existing `organizations.id`. Use the final HTTPS application origin for `FRONTEND_URL`, `OIDC_REDIRECT_URI`, and `OIDC_POST_LOGOUT_REDIRECT_URI`; register both redirect URLs exactly with the identity provider. Set `OIDC_ISSUER_URL` to the provider's actual issuer URL. The proposed Authentik host is `auth.adequatemedia.net`; the final application host has not been assigned and is not hardcoded.

The example Compose file binds port 3001 to the VM loopback interface. Put Traefik on that host or change the binding to a private service address with OPNsense restrictions. Proxy HTTPS and WebSockets. `/health` reports database readiness. The app container does not run migrations automatically. After backup and isolated restore testing, the explicit maintenance command is:

```sh
docker compose --env-file .env.citadelle -f compose.citadelle.yml --profile maintenance run --rm migrate
```

The additive migration creates identity mapping and session tables. It does not rewrite existing users, business data, or audit rows. Back up and verify PostgreSQL, object storage, and configuration before cutover. Keep the original database and Clerk configuration available for rollback. Rebuild with matching Clerk frontend flags and `AUTH_PROVIDER=clerk` if rollback is required; the new tables can remain unused.

Cash, card, and split POS entries record money collected externally. PrintFlow does not charge cards. Local PostgreSQL and Authentik can avoid a public-internet dependency for login and core writes, but hosted R2 uploads, email, and telemetry remain external until separately migrated. An established local session lasts at most eight hours if the identity provider is unavailable; fresh login requires it.

Run the backend tests, typecheck, lint, build, and isolated PostgreSQL migration and transaction tests. Build both SaaS and OIDC frontends. CI includes both container builds and an isolated PostgreSQL 15 service. See [PRINTFLOW_AUTH_001.md](PRINTFLOW_AUTH_001.md) for the inventory, linking procedure, recovery paths, and verification limits.
