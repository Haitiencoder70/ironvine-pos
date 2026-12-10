import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef } from 'react';
import { api } from '../lib/api';
import toast from 'react-hot-toast';
import { useIsReady } from './useIsReady';
import { isCitadelle } from '../config/deploymentProfile';

export interface BillingUsage {
  plan: 'FREE' | 'STARTER' | 'PRO' | 'ENTERPRISE';
  subscriptionStatus: string | null;
  trialEndsAt: string | null;
  subscriptionEndsAt: string | null;
  hasStripeCustomer: boolean;
  hasStripeSubscription: boolean;
  usage: {
    orders:         { current: number; max: number };
    customers:      { current: number; max: number };
    users:          { current: number; max: number };
    inventoryItems: { current: number; max: number };
  };
}

export function useBillingUsage() {
  const isReady = useIsReady();
  return useQuery<BillingUsage>({
    queryKey: ['billing', 'usage'],
    queryFn: async () => {
      const res = await api.get<BillingUsage>('/billing/usage');
      return res.data;
    },
    enabled: isReady && !isCitadelle,
  });
}

export function useCreateCheckout() {
  const attempts = useRef(new Map<string, string>());
  return useMutation({
    mutationFn: async (plan: 'STARTER' | 'PRO' | 'ENTERPRISE') => {
      let attemptId = attempts.current.get(plan);
      if (!attemptId) { attemptId = crypto.randomUUID(); attempts.current.set(plan, attemptId); }
      const res = await api.post<{ url: string }>('/billing/checkout', { plan, attemptId });
      return res.data.url;
    },
    onSuccess: (url) => {
      window.location.href = url;
    },
    onError: () => {
      toast.error('Failed to start checkout. Please try again.');
    },
  });
}

export function useOpenPortal() {
  return useMutation({
    mutationFn: async () => {
      const res = await api.post<{ url: string }>('/billing/portal');
      return res.data.url;
    },
    onSuccess: (url) => {
      window.location.href = url;
    },
    onError: () => {
      toast.error('Failed to open billing portal. Please try again.');
    },
  });
}

export interface BillingPlan {
  key: 'FREE' | 'STARTER' | 'PRO' | 'ENTERPRISE';
  label: string;
  priceCents: number | null;
  popular: boolean;
  active: boolean;
  stripePriceConfigured: boolean;
  limits: {
    users: number;
    ordersPerMonth: number;
    customers: number;
    inventoryItems: number;
  };
  features: string[];
}

export function useBillingPlans() {
  return useQuery<BillingPlan[]>({
    queryKey: ['billing', 'plans'],
    queryFn: async () => {
      const res = await api.get<BillingPlan[]>('/billing/plans');
      return res.data;
    },
    staleTime: 10 * 60 * 1000,
    enabled: !isCitadelle,
  });
}
