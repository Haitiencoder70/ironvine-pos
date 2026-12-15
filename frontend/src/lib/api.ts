import axios, { type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import toast from 'react-hot-toast';
import { useOfflineStore } from '../store/offlineStore';
import { API_BASE_URL, offlineSync, QueuedMutationError, isQueuedMutation, supportsOfflineMutation, withMutationLock } from '../services/offlineSync';
import { freshIdentityToken, getIdentity, isCurrentIdentity, isIdentityReady, setIdentityTokenProvider } from './browserIdentity';
import { loadOfflineRead, saveOfflineRead } from './offlineDatabase';
import { getCurrentSubdomain } from '../utils/tenant';
let onPlanLimitExceeded: ((message?: string) => void) | null = null;
export function setUpgradeModalHandler(fn: (message?: string) => void): void { onPlanLimitExceeded = fn; }
export const api = axios.create({ baseURL: API_BASE_URL, headers: { 'Content-Type': 'application/json' }, withCredentials: true, timeout: 8000 });
let clerkToken: string | null = null;
let clerkTokenProvider: (() => Promise<string | null>) | null = null;
export function setApiToken(token: string | null): void { clerkToken = token; }
export function setApiTokenProvider(provider: (() => Promise<string | null>) | null): void {
  clerkTokenProvider = provider;
  setIdentityTokenProvider(provider);
}
export function getApiToken(): string | null { return clerkToken; }
const cacheableRead = /^\/(auth\/me|orders|customers|inventory|vendors|purchase-orders|shipments|products|product-categories|pos|dashboard|reports|settings\/org|organization)(?:[/?]|$)/;
const publicRequest = /^\/(public|organizations\/check-slug|organizations\/signup|invites)(?:[/?]|$)/;
api.interceptors.request.use(async (config: InternalAxiosRequestConfig) => {
  const snapshot = getIdentity();
  const method = (config.method ?? 'get').toLowerCase();
  const url = config.url ?? '';
  const protectedRequest = !publicRequest.test(url);
  if (protectedRequest && snapshot && url !== '/auth/me' && !isIdentityReady()) throw new Error('Your account is still being verified.');
  const token = snapshot ? null : await clerkTokenProvider?.() ?? clerkToken;
  if (token) { clerkToken = token; config.headers['Authorization'] = `Bearer ${token}`; }
  const subdomain = getCurrentSubdomain();
  if (subdomain) config.headers['X-Organization-Slug'] = subdomain;
  const adapter = axios.getAdapter(config.adapter ?? api.defaults.adapter);
  // Older service workers may still control this tab during an update. Make their
  // URL-keyed caches identity-specific until the NetworkOnly worker takes over.
  if (snapshot && method === 'get') config.url = `${url}${url.includes('?') ? '&' : '?'}_pf_identity=${encodeURIComponent(snapshot.key)}`;
  const requestKey = api.getUri(config);
  const read = method === 'get' && cacheableRead.test(url);
  const businessWrite = supportsOfflineMutation(url, method, config.data);
  const originalData: unknown = config.data;
  if (snapshot && protectedRequest) config.signal = snapshot.signal;
  config.adapter = async (request): Promise<AxiosResponse> => {
    const assertCurrent = (): void => {
      if (snapshot && !isCurrentIdentity(snapshot)) throw new axios.CanceledError('Account changed');
    };
    const readCached = async (): Promise<AxiosResponse | undefined> => {
      if (!snapshot || !read) return;
      const cached = await loadOfflineRead(snapshot, requestKey);
      assertCurrent();
      if (cached !== undefined) return { data: cached, status: 200, statusText: 'Offline snapshot', headers: { 'x-offline-snapshot': 'true' }, config: request };
    };
    const send = async (): Promise<AxiosResponse> => {
      assertCurrent();
      let requestId: string | undefined;
      if (businessWrite) {
        if (!snapshot || !isIdentityReady()) throw new Error('Verify your account before saving changes.');
        const suppliedId = request.headers.get('Idempotency-Key');
        const requestKey = typeof suppliedId === 'string' && suppliedId.length > 0 ? suppliedId : crypto.randomUUID();
        const prior = (await offlineSync.entries()).find(row => row.id === requestKey);
        if (prior) throw new QueuedMutationError(prior.id);
        const mutation = await offlineSync.enqueue(url, method, originalData, requestKey, snapshot);
        requestId = mutation.id;
        request.headers['Idempotency-Key'] = requestId;
      }
      try {
        assertCurrent();
        if (snapshot && navigator.onLine) {
          const freshToken = await freshIdentityToken(snapshot);
          if (freshToken) request.headers['Authorization'] = `Bearer ${freshToken}`;
        }
        if (!navigator.onLine) {
          const cached = await readCached();
          if (cached) return cached;
          throw new axios.AxiosError('Offline: no saved data is available for this account.', 'ERR_NETWORK', request);
        }
        const response = await adapter(request);
        assertCurrent();
        if (snapshot && read) await saveOfflineRead(snapshot, requestKey, response.data);
        if (requestId) await offlineSync.complete(requestId);
        assertCurrent();
        return response;
      } catch (error) {
        if (requestId) {
          await offlineSync.recordFailure(requestId, error);
          if (!axios.isAxiosError(error) || !error.response) throw new QueuedMutationError(requestId);
        }
        if ((!axios.isAxiosError(error) || !error.response) && !axios.isCancel(error)) {
          useOfflineStore.getState().setBackendReachable(false);
          const cached = await readCached();
          if (cached) return cached;
        }
        throw error;
      }
    };
    return businessWrite ? withMutationLock(send) : send();
  };
  return config;
});
api.interceptors.response.use((response) => {
  if (response.headers['x-offline-snapshot'] !== 'true') useOfflineStore.getState().setBackendReachable(true);
  return response;
}, (error: unknown) => {
  if (axios.isCancel(error)) return Promise.reject(error);
  if (isQueuedMutation(error)) {
    toast.success(error.message, { id: 'saved-offline', duration: 8000 });
    return Promise.reject(error);
  }
  const response = axios.isAxiosError(error) ? error.response : undefined;
  const data = response?.data as { error?: string; code?: string } | undefined;
  if (import.meta.env.VITE_DEPLOYMENT_PROFILE !== 'citadelle' && response?.status === 409 && data?.code === 'ORG_SETUP_REQUIRED' && !/^\/(signup|sign-up)/.test(window.location.pathname)) window.location.href = '/signup';
  else if (response?.status === 402 && onPlanLimitExceeded) onPlanLimitExceeded(data?.error);
  else toast.error(data?.error ?? (error instanceof Error ? error.message : 'Unable to complete the request.'), { id: 'api-error' });
  return Promise.reject(error);
});

export interface AuditLogEntry {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  entityLabel: string | null;
  description: string;
  metadata: Record<string, unknown> | null;
  performedBy: string;
  ipAddress: string | null;
  organizationId: string;
  createdAt: string;
}

export interface AuditLogResponse {
  data: AuditLogEntry[];
  total: number;
  page: number;
  limit: number;
}

export const settingsApi = {
  getAuditLog: async (page = 1, limit = 20): Promise<AuditLogResponse> => {
    const res = await api.get<AuditLogResponse>('/audit-log', { params: { page, limit } });
    return res.data;
  },
};

// Helper exposed for catch blocks inside components/hooks if needed
export function getApiError(e: unknown): string {
  if (axios.isAxiosError(e) && e.response?.data?.error) {
    return e.response.data.error;
  }
  if (e instanceof Error) return e.message;
  return 'An unknown error occurred';
}
