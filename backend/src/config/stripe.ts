import Stripe from 'stripe';
import { env } from './env';

let stripeClient: Stripe | undefined;

export function getStripe(): Stripe {
  if (env.DEPLOYMENT_PROFILE === 'citadelle') throw new Error('Subscription billing is disabled in the Citadelle profile');
  if (!env.STRIPE_SECRET_KEY) throw new Error('STRIPE_SECRET_KEY is required for subscription billing');
  stripeClient ??= new Stripe(env.STRIPE_SECRET_KEY, { apiVersion: '2025-02-24.acacia' });
  return stripeClient;
}

export const PRICE_IDS = {
  STARTER:    env.STRIPE_PRICE_STARTER,
  PRO:        env.STRIPE_PRICE_PRO,
  ENTERPRISE: env.STRIPE_PRICE_ENTERPRISE,
} as const;

export type PaidPlan = keyof typeof PRICE_IDS;

export const isStripeConfigured = env.DEPLOYMENT_PROFILE !== 'citadelle' && !!env.STRIPE_SECRET_KEY;
