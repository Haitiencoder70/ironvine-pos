import { beforeEach, expect, it } from 'vitest';
import { useAuthStore } from '../store/authStore';
import { queryClient } from './queryClient';
import { resetBrowserSession } from './sessionLifecycle';

beforeEach(() => { queryClient.clear(); });
it('clears cached tenant data and readiness immediately on switching identity', () => {
  useAuthStore.setState({ isTokenReady: true });
  queryClient.setQueryData(['orders'], { secret: 'old tenant' });
  resetBrowserSession({ userId: 'next-user', organizationId: 'next-org', slug: null });
  expect(queryClient.getQueryData(['orders'])).toBeUndefined();
  expect(useAuthStore.getState().isTokenReady).toBe(false);
  expect(useAuthStore.getState().user).toBeNull();
});
