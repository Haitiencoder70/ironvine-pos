import 'fake-indexeddb/auto';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import { OfflineBanner } from './OfflineBanner';
import { openOfflineDatabase } from '../../lib/offlineDatabase';
import { setBrowserIdentity, setIdentityReady, setIdentityTokenProvider, getIdentity } from '../../lib/browserIdentity';
import { offlineSync } from '../../services/offlineSync';
import { useAuthStore } from '../../store/authStore';
import { useOfflineStore } from '../../store/offlineStore';
vi.mock('axios', async () => {
  const actual = await vi.importActual<typeof import('axios')>('axios');
  return { ...actual, default: Object.assign(vi.fn(), { isAxiosError: actual.default.isAxiosError }) };
});
beforeEach(async () => {
  const db = await openOfflineDatabase(); await db.clear('mutation-queue');
  setBrowserIdentity({ userId: 'alice', organizationId: 'shop', slug: 'shop' });
  setIdentityReady(true); setIdentityTokenProvider(async () => `header.${btoa(JSON.stringify({ sub: 'alice', org_id: 'shop' }))}.signature`);
  useAuthStore.setState({ identityKey: getIdentity()?.key });
  useOfflineStore.setState({ isOnline: true, queuedMutations: 0, failedMutations: 0, quarantinedMutations: 0, isSyncing: false, syncError: null });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_name: string, callback: () => Promise<unknown>) => callback() } });
});
it('shows pending writes online, exposes recovery, and retries the same saved request', async () => {
  const row = await offlineSync.enqueue('/orders', 'post', { customerId: 'one' });
  await offlineSync.recordFailure(row.id, new Error('Response lost'));
  render(<OfflineBanner />);
  expect(screen.getByText(/1 changes awaiting server confirmation/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
  expect(await screen.findByText(row.id)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Export for recovery' })).toBeInTheDocument();
  const retry = screen.getByRole('button', { name: 'Retry pending changes' });
  expect(retry.className).toContain('min-h-[44px]');
  vi.mocked(axios).mockResolvedValue({ data: {} });
  await act(async () => { fireEvent.click(retry); });
  await waitFor(() => expect(screen.queryByText(row.id)).not.toBeInTheDocument());
  expect(await offlineSync.entries()).toEqual([]);
});
