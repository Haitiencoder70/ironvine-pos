-- Additive authentication mapping. Existing users, organizations, and audit rows are untouched.
CREATE TABLE "auth_identities" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "auth_identities_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "auth_identities_issuer_subject_key" ON "auth_identities"("issuer", "subject");
CREATE UNIQUE INDEX "auth_identities_userId_issuer_key" ON "auth_identities"("userId", "issuer");
CREATE INDEX "auth_identities_organizationId_idx" ON "auth_identities"("organizationId");
ALTER TABLE "auth_identities" ADD CONSTRAINT "auth_identities_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "auth_identities" ADD CONSTRAINT "auth_identities_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "auth_sessions" (
    "tokenHash" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "auth_sessions_pkey" PRIMARY KEY ("tokenHash")
);
CREATE INDEX "auth_sessions_organizationId_expiresAt_idx" ON "auth_sessions"("organizationId", "expiresAt");
CREATE INDEX "auth_sessions_userId_idx" ON "auth_sessions"("userId");
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "oidc_logins" (
    "stateHash" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "verifier" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "oidc_logins_pkey" PRIMARY KEY ("stateHash")
);
CREATE INDEX "oidc_logins_organizationId_expiresAt_idx" ON "oidc_logins"("organizationId", "expiresAt");
ALTER TABLE "oidc_logins" ADD CONSTRAINT "oidc_logins_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
