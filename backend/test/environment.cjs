// Never inherit a live database or third-party credentials into a test worker.
const target = process.env.TEST_DATABASE_URL || 'postgresql://testuser:testpass@127.0.0.1:55433/printflow_hardening_test';
const url = new URL(target);
if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !url.pathname.endsWith('_test')) {
  throw new Error('Tests require a loopback PostgreSQL database with a name ending in _test');
}
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = target;
process.env.DIRECT_URL = target;
process.env.TEST_DATABASE_URL = target;
process.env.CLERK_SECRET_KEY = 'sk_test_isolated';
process.env.CLERK_PUBLISHABLE_KEY = 'pk_test_ZXhhbXBsZS5jbGVyay5hY2NvdW50cy5kZXYk';
process.env.STRIPE_SECRET_KEY = 'sk_test_isolated';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_isolated';
process.env.STRIPE_PRICE_PRO = 'price_pro_test';
process.env.FRONTEND_URL = 'http://localhost:5173';
process.env.CORS_ORIGINS = 'http://localhost:5173';
for (const key of ['RESEND_API_KEY', 'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'S3_ENDPOINT', 'S3_PUBLIC_URL', 'TWILIO_AUTH_TOKEN', 'REDIS_URL', 'SENTRY_DSN']) delete process.env[key];
