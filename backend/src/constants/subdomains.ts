import { AppError } from '../middleware/errorHandler';

export const RESERVED_SUBDOMAINS = new Set([
  'accounts',
  'admin',
  'api',
  'app',
  'assets',
  'auth',
  'billing',
  'cdn',
  'clerk',
  'mail',
  'pos',
  'staging',
  'status',
  'support',
  'www',
]);

const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/;

export function validateSubdomain(subdomain: string): void {
  if (!SUBDOMAIN_RE.test(subdomain)) {
    throw new AppError(
      400,
      'Subdomain must be 3–63 characters using lowercase letters, numbers, and hyphens, and cannot start or end with a hyphen.',
      'INVALID_SUBDOMAIN',
    );
  }

  if (RESERVED_SUBDOMAINS.has(subdomain)) {
    throw new AppError(400, 'This subdomain is reserved.', 'RESERVED_SUBDOMAIN');
  }
}
