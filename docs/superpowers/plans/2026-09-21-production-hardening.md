# Production hardening implementation plan

> Execute using superpowers:subagent-driven-development. User authorized all review recommendations and UI verification. Work only in this isolated checkout; preserve the original checkout.

**Goal:** Close the reviewed security, correctness, offline, and deployment gaps with executable regression coverage.

**Architecture:** Keep Clerk, Express, tenant-scoped Prisma, React Query, IndexedDB, and Stripe. Centralize membership and entitlements at API boundaries; use transactions and request idempotency for business writes; keep browser state scoped to the verified identity. Add only additive schema migrations. External payment, production migration, and deployment operations remain separate from local verification.

**Tech stack:** TypeScript strict, React, Express 5, Prisma 6, PostgreSQL, Clerk, Stripe, Jest, Vitest, Playwright.

**Spec:** The approved repository review and five-batch repair sequence in this task, elaborated below.

## Constraints and acceptance

- Preserve user changes. Never use production credentials for tests or send real transactional messages.
- No new `any`, custom authentication, silent data loss, tenant ambiguity, or touch targets below 44px.
- Each task starts by reproducing its defect with focused behavioral tests and ends with passing focused checks, typecheck, and lint.
- Use verified tenant foreign IDs, transactionally consistent writes, persisted deduplication, and server-side validation; frontend checks are additional UX only.
- Existing card/split POS entries record externally collected payments: require a reference and reconciled amounts; do not pretend a label charges a card.
- Legacy unscoped offline writes must be quarantined, never silently assigned to the next identity or deleted.
- Changes to production schema history require operator comparison and backup; do not run migration resolve on a live database.

## Task 1: Membership and tenant authorization

Ownership: backend middleware auth/authorize/tenantIsolation, routes organizationRoutes, controllers organizationController/authController, services inviteService/settingsService, socket authentication in index.ts and lib/socket.ts; associated tests.

- [ ] Reproduce inactive-user access and alternate team/billing route bypass; introduce a shared active local membership gate after tenant resolution and before protected handlers. Keep JIT creation only for verified Clerk membership and enforce seat limits.
- [ ] Use consistent local permissions for organization routes; synchronize removal/role changes with Clerk safely, and revoke socket access.
- [ ] Require admin authority before updating an existing Clerk organization on signup. Bind invitations to verified email, check seats, create Clerk membership, and atomically consume tokens with recoverable retries.
- [ ] Force scoped operations to reject conflicting explicit tenant IDs; preserve explicit background/public use only through documented scope.
- [ ] Add targeted tests and review the entire removed-user and invite acceptance business paths.

## Task 2: Browser identity, offline persistence, UI

Ownership: frontend auth/store/main/api/offline/query hooks/PWA/socket files and new frontend tests. Do not change backend schema or dependencies without coordination.

- [ ] Reproduce cache leakage on organization switch and replay under another user. Key persisted data by user and Clerk org; clear/cancel in-memory queries and auth readiness on transitions.
- [ ] Replace generic service-worker API caching with identity-safe application storage; preserve explicit offline read access for the same verified identity.
- [ ] Persist request IDs before submission. Queue only supported JSON business mutations; preserve failures with retry/recovery UI and quarantine legacy entries. Serialize across tabs and refresh tokens on replay. Backend consumes `Idempotency-Key` and rejects duplicate concurrent operations.
- [ ] Synchronize frontend permissions from the backend current-user endpoint and reconnect sockets when identity changes.
- [ ] Add regression tests for switching, failure retention, stale replay, duplicate sync, and queued-result UX. Keep touch targets at least 44px.

## Task 3: Billing lifecycle and entitlements

Ownership: backend services billingService/stripeService/organizationService/provisioningService, controllers billingController, middleware usage, billing validators/routes, constants plans, billing tests. Coordinate schema additions with root.

- [ ] Reproduce paid signup before checkout: initial org always FREE trial with requested plan kept separate from effective entitlements.
- [ ] Deduplicate verified events transactionally; reconcile latest Stripe subscription, update plan and limits atomically, handle unknown prices safely, and avoid stale state from invoice events.
- [ ] Prevent duplicate subscriptions and use per-attempt checkout idempotency. Validate return origins.
- [ ] Enforce applicable subscription status and calendar-month quotas consistently, including POS; preserve billing recovery/read routes. Count and create races need transaction or explicit quota locking.
- [ ] Add focused tests for abandoned checkout, duplicates, upgrades/downgrades, limits, and payment recovery.

## Task 4: Revenue and inventory integrity

Ownership: root; POS/order/purchaseOrder/product/inventory services and validators, new behavioral tests.

- [ ] Reject over-discounts and under-tender, require external card references and balanced split amounts, price from trusted catalog unless override authorized, round currency consistently, and recalculate edited order totals.
- [ ] Lock order and stock rows in deterministic order before checking/decrementing; reject duplicate receiving lines before writes. Preserve cancellation and stock reservation invariants.
- [ ] Validate category/add-on/PO relation tenant ownership on writes and make template replacement transactional.
- [ ] Add server mutation deduplication using tenant/user/request key, payload fingerprint, and stored result, coordinated with frontend.

## Task 5: Uploads and public tracking

Ownership: root; image/storage services/controllers/routes, tracking routes/controller, new additive migration and tests; frontend tracking route coordinated with Task 2.

- [ ] Validate owning entity and actual image contents; rasterize SVG; enforce actual total storage quota and cleanup partial uploads. Store object keys and fail visibly on failed deletion.
- [ ] Use revocable random tracking tokens with a minimal DTO; wire public UI. Existing internal IDs must no longer grant access.

## Task 6: Release safety and dependencies

Ownership: root; test harness, package manifests/locks, Docker/CI, health, backup/scheduler, docs.

- [ ] Make tests use a dedicated local test database with both DATABASE_URL and DIRECT_URL forced to that target, serial shared fixtures, and no production env fallback.
- [ ] Run clean migrations against isolated PostgreSQL, validate schema, and document existing-database reconciliation as a release gate.
- [ ] Add unit/integration/frontend checks and build to PR CI; require explicit deployment hook only after checks. Add readiness 503 on DB failure, non-root runtime, Docker exclusions, and explicit direct connection handling.
- [ ] Patch audited dependencies without blind major upgrades, rerun tests/build/audits.
- [ ] Replace incomplete backup export with complete pg_dump/object recovery guidance and executable restore verification; coordinate scheduled jobs across replicas.
- [ ] Run integrated regression suite and browser checks; obtain independent whole-branch review, fix actionable findings, then record exact verification and remaining live-environment prerequisites.

## Progress

- Initial branch: codex/production-hardening, based on 85dc6ae.
- Original checkout unchanged. Native worktree created.
- Ruling: existing approval covers architectural implementation and routine choices; use task ownership for independent work and review completed diffs.
- Environment: Docker CLI exists but daemon was not running at setup. Start isolated local services only; never borrow live credentials.

## Interface review

| Producers / consumers | Shared interface | Decision |
| --- | --- | --- |
| 1 / 2 | current-user and verified identity | Backend db user is permission authority; browser scopes by Clerk user/org. |
| 2 / 4 | replay | Idempotency-Key on supported JSON mutations; persistent server result tied to tenant/user and request payload. |
| 1 / 3 | signup | Auth controller remains Task 1; initial entitlement is implemented in Task 3 organization service. |
| 3 / 4 | POS gates | Task 3 exposes entitlement check; root mounts global applicable write guard. |
| 5 / 2 | tracking UI | Root adds public route separately after Task 2 edits settle. |
| All / 6 | schema, deps, tests | Root owns schema and package files; agents request additions. Shared DB tests run serially. |

All tasks require observable regressions; infrastructure and docs are validated by their consuming command or process rather than source-text assertions.
