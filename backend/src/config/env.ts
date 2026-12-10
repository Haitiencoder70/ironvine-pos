import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DEPLOYMENT_PROFILE: z.enum(['saas', 'citadelle']).default('saas'),
  CITADELLE_ORGANIZATION_ID: z.string().min(1).optional(),
  PORT: z.coerce.number().default(process.env.PORT ? Number(process.env.PORT) : 3001),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  CLERK_SECRET_KEY: z.string().min(1, 'CLERK_SECRET_KEY is required').transform(s => s.replace(/^"|"$/g, '').trim()),
  CLERK_PUBLISHABLE_KEY: z.string().min(1, 'CLERK_PUBLISHABLE_KEY is required').transform(s => s.replace(/^"|"$/g, '').trim()),
  STRIPE_SECRET_KEY: z.string().min(1).optional(),
  STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),
  STRIPE_PRICE_STARTER: z.string().min(1).optional(),
  STRIPE_PRICE_PRO: z.string().min(1).optional(),
  STRIPE_PRICE_ENTERPRISE: z.string().min(1).optional(),
  RESEND_API_KEY: z.string().min(1).optional(),
  S3_BUCKET: z.string().min(1).optional(),
  S3_PRIVATE_BUCKET: z.string().min(1).optional(),
  S3_REGION: z.string().min(1).default('us-east-1'),
  S3_ACCESS_KEY: z.string().min(1).optional(),
  S3_SECRET_KEY: z.string().min(1).optional(),
  S3_ENDPOINT: z.string().url().optional(),
  S3_PUBLIC_URL: z.string().url().optional(),
  FRONTEND_URL: z.string().url().default('http://localhost:5173'),
  CORS_ORIGINS: z.string().default('http://localhost:5173,https://pos.printflowpos.com'),
  PLATFORM_NOTIFY_EMAIL: z.string().email().optional(),
}).superRefine((value, ctx) => {
  if (value.DEPLOYMENT_PROFILE === 'citadelle' && !value.CITADELLE_ORGANIZATION_ID) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['CITADELLE_ORGANIZATION_ID'], message: 'CITADELLE_ORGANIZATION_ID is required in the Citadelle profile' });
  }
  if (value.NODE_ENV !== 'production') return;

  const requiredInProduction: Array<keyof typeof value> = [
    'S3_BUCKET',
    'S3_PRIVATE_BUCKET',
    'S3_ACCESS_KEY',
    'S3_SECRET_KEY',
    'S3_ENDPOINT',
    'S3_PUBLIC_URL',
  ];
  if (value.DEPLOYMENT_PROFILE === 'saas') {
    requiredInProduction.push('STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'RESEND_API_KEY');
  }

  for (const key of requiredInProduction) {
    const current = value[key];
    if (typeof current !== 'string' || current.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `${key} is required in production`,
      });
    }
  }
  if (value.S3_BUCKET && value.S3_PRIVATE_BUCKET && value.S3_BUCKET === value.S3_PRIVATE_BUCKET) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['S3_PRIVATE_BUCKET'], message: 'Private storage must use a separate bucket' });
  }
});

function parseEnv(): z.infer<typeof envSchema> {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    const missing = result.error.issues
      .map((issue) => `  ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment variables:\n${missing}`);
  }

  return result.data;
}

export const env = parseEnv();

// Mutate process.env directly so external libraries like clerkMiddleware
// that read directly from process.env get the cleaned/unquoted versions.
process.env.CLERK_SECRET_KEY = env.CLERK_SECRET_KEY;
process.env.CLERK_PUBLISHABLE_KEY = env.CLERK_PUBLISHABLE_KEY;

export type Env = typeof env;
