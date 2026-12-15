import { useLayoutEffect } from 'react';
import axios from 'axios';
import { z } from 'zod';
import { api } from '../../lib/api';
import { getIdentity, identityKey, isCurrentIdentity, setIdentityReady } from '../../lib/browserIdentity';
import { removeIdentityReads } from '../../lib/offlineDatabase';
import { resetBrowserSession } from '../../lib/sessionLifecycle';
import { queryClient } from '../../lib/queryClient';
import { useAuthStore } from '../../store/authStore';
import { offlineSync } from '../../services/offlineSync';
import { currentUserSchema } from './AuthSync';

const sessionSchema = z.object({ data: z.object({ userId: z.string(), organizationId: z.string() }) });

export function OidcAuthSync(): null {
  useLayoutEffect(() => {
    let live = true;
    let verifying = false;
    useAuthStore.setState({ oidcSessionChecked: false, isOrgLoading: true });
    const verify = async (): Promise<void> => {
      if (!live || verifying) return;
      verifying = true;
      let networkFailure = false;
      try {
        let sessionResponse: Response;
        try {
          sessionResponse = await fetch('/api/oidc/session', { credentials: 'same-origin', cache: 'no-store' });
        } catch (error) {
          networkFailure = true;
          throw error;
        }
        if (!sessionResponse.ok) throw new Error('No active session');
        const session = sessionSchema.parse(await sessionResponse.json()).data;
        if (!live) return;
        const previous = getIdentity();
        if (!previous || previous.identity.userId !== session.userId || previous.identity.organizationId !== session.organizationId) {
          resetBrowserSession({ userId: session.userId, organizationId: session.organizationId, slug: null });
        }
        const snapshot = getIdentity();
        if (!snapshot) throw new Error('No active identity');
        const response = await api.get<{ data: unknown }>('/auth/me');
        const user = currentUserSchema.parse(response.data.data);
        if (!live || !isCurrentIdentity(snapshot)) return;
        if (user.clerkUserId !== session.userId || user.organization.clerkOrgId !== session.organizationId) {
          throw new Error('Employee and organization identity mismatch.');
        }
        setIdentityReady(true);
        useAuthStore.setState({
          user: { ...user, imageUrl: user.avatarUrl ?? undefined },
          organization: { ...user.organization, logoUrl: user.organization.logoUrl ?? undefined },
          isTokenReady: true, isOrgLoading: false, orgError: null,
          identityKey: identityKey(snapshot.identity), oidcSessionChecked: true,
        });
        await offlineSync.refresh();
        void offlineSync.sync();
      } catch (error) {
        if (!live) return;
        const snapshot = getIdentity();
        if (snapshot && (networkFailure || (axios.isAxiosError(error) && !error.response))) return;
        if (snapshot && axios.isAxiosError(error) && [401, 403].includes(error.response?.status ?? 0)) await removeIdentityReads(snapshot);
        resetBrowserSession(null);
        void queryClient.cancelQueries();
        useAuthStore.setState({ oidcSessionChecked: true, isOrgLoading: false, orgError: error instanceof Error ? error.message : 'Unable to verify your account.' });
      } finally { verifying = false; }
    };
    void verify();
    const timer = setInterval(() => { void verify(); }, 60_000);
    window.addEventListener('online', verify);
    return () => { live = false; clearInterval(timer); window.removeEventListener('online', verify); resetBrowserSession(null); };
  }, []);
  return null;
}
