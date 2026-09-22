import { queryClient } from './queryClient';
import { setBrowserIdentity, type BrowserIdentity } from './browserIdentity';
import { setApiToken, setApiTokenProvider } from './api';
import { useAuthStore } from '../store/authStore';
import { useOfflineStore } from '../store/offlineStore';
import { disconnectSocket } from '../services/socket';
export function resetBrowserSession(identity: BrowserIdentity | null): void {
  setBrowserIdentity(identity);
  setApiToken(null);
  setApiTokenProvider(null);
  void queryClient.cancelQueries();
  queryClient.clear();
  disconnectSocket();
  useAuthStore.setState({ user: null, organization: null, isTokenReady: false, isOrgLoading: !!identity, orgError: null, identityKey: null });
  useOfflineStore.setState({ queuedMutations: 0, failedMutations: 0, quarantinedMutations: 0, syncError: null });
}
