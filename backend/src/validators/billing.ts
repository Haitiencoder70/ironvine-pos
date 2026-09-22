import { z } from 'zod';

export const checkoutSchema = z.object({
  plan: z.enum(['STARTER', 'PRO', 'ENTERPRISE']),
  returnUrl: z.string().url().optional(),
  attemptId: z.string().uuid().optional(),
});

export const portalSchema = z.object({
  returnUrl: z.string().url().optional(),
});
