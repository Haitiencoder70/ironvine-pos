# Security

## Secrets and source archives

- Never commit real secrets or populated `.env` files. Keep only sanitized `.env.example` templates in source control.
- Store production secrets in the deployment provider's encrypted environment or secret-management settings.
- Create source archives with `git archive` so ignored local files, worktrees, caches, and environment files are excluded.
- If a credential is exposed, rotate it with the provider. Deleting the file or removing it from a later commit does not invalidate a compromised credential.
