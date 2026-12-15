import { useLayoutEffect } from 'react';
import { useAuth } from '@clerk/clerk-react';
import axios from 'axios';
import { z } from 'zod';
import { api, setApiTokenProvider } from '../../lib/api';
import { getIdentity, identityKey, isCurrentIdentity, setIdentityReady } from '../../lib/browserIdentity';
import { removeIdentityReads } from '../../lib/offlineDatabase';
import { resetBrowserSession } from '../../lib/sessionLifecycle';
import { queryClient } from '../../lib/queryClient';
import { useAuthStore } from '../../store/authStore';
import { getCurrentSubdomain } from '../../utils/tenant';
import { offlineSync } from '../../services/offlineSync';
import { heartbeatService } from '../../services/heartbeatService';

export const currentUserSchema = z.object({
  id: z.string(), clerkUserId: z.string(), email: z.string(), firstName: z.string(), lastName: z.string(),
  avatarUrl: z.string().nullable().optional(), organizationId: z.string(), isActive: z.literal(true),
  role: z.enum(['OWNER', 'ADMIN', 'MANAGER', 'STAFF', 'VIEWER']), customPermissions: z.record(z.boolean()).nullable().optional(),
  organization: z.object({ id: z.string(), clerkOrgId: z.string(), name: z.string(), slug: z.string(),
    plan: z.enum(['FREE', 'STARTER', 'PRO', 'ENTERPRISE']), subscriptionStatus: z.string().nullable(),
    logoUrl: z.string().nullable().optional(), trialEndsAt: z.string().nullable().optional(),
    taxRate: z.coerce.number().nonnegative().default(0),
    orderNumberPrefix: z.string().optional(), currency: z.string().optional(), timezone: z.string().optional(),
  }),
});
export function AuthSync(): null {
  const { userId, orgId, isLoaded, isSignedIn, getToken } = useAuth();
  useLayoutEffect(() => {
    const identity = isLoaded && isSignedIn && userId && orgId ? { userId, organizationId: orgId, slug: getCurrentSubdomain() } : null;
    resetBrowserSession(identity);
    // Public setup routes still need a Clerk user token before an org exists.
    setApiTokenProvider(() => getToken({ skipCache: true }));
    if (!identity) return () => resetBrowserSession(null);
    const snapshot = getIdentity();
    if (!snapshot) return;
    let verifying = false;
    const verify = async (): Promise<void> => {
      if (verifying || !isCurrentIdentity(snapshot)) return;
      verifying = true;
      try {
        const response = await api.get<{ data: unknown }>('/auth/me');
        const user = currentUserSchema.parse(response.data.data);
        if (!isCurrentIdentity(snapshot)) return;
        if (user.clerkUserId !== identity.userId || user.organization.clerkOrgId !== identity.organizationId || (identity.slug && user.organization.slug !== identity.slug)) throw new Error('Your account does not match this organization.');
        setIdentityReady(true);
        useAuthStore.setState({ user: { ...user, imageUrl: user.avatarUrl ?? undefined }, organization: { ...user.organization, logoUrl: user.organization.logoUrl ?? undefined }, isTokenReady: true, isOrgLoading: false, orgError: null, identityKey: identityKey(identity) });
        await offlineSync.refresh();
        if (response.headers['x-offline-snapshot'] !== 'true') void offlineSync.sync();
      } catch (error) {
        if (!isCurrentIdentity(snapshot)) return;
        // Server rejection must never fall back to a previously authorized account snapshot.
        if (axios.isAxiosError(error) && [401, 403].includes(error.response?.status ?? 0)) await removeIdentityReads(snapshot);
        setIdentityReady(false);
        void queryClient.cancelQueries();
        queryClient.clear();
        useAuthStore.setState({ user: null, organization: null, isTokenReady: false, isOrgLoading: false, identityKey: null, orgError: error instanceof Error ? error.message : 'Unable to verify your account.' });
      } finally { verifying = false; }
    };
    void verify();
    const timer = setInterval(() => { void verify(); }, 60_000);
    window.addEventListener('online', verify);
    heartbeatService.startHeartbeatLoop();
    return () => { clearInterval(timer); window.removeEventListener('online', verify); resetBrowserSession(null); };
  }, [isLoaded, isSignedIn, userId, orgId, getToken]);
  return null;
}
