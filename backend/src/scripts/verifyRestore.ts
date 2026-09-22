import 'dotenv/config';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

interface Manifest { objects: Array<{ bucket: string; key: string; bytes: number; sha256: string }> }

async function run(): Promise<void> {
  const root = path.resolve(process.argv[2] ?? '');
  const restoreUrl = process.env['RESTORE_TEST_DATABASE_URL'];
  if (!restoreUrl || !new URL(restoreUrl).pathname.endsWith('_restore_test')) throw new Error('RESTORE_TEST_DATABASE_URL must name a dedicated database ending in _restore_test');
  const url = new URL(restoreUrl);
  const env = { ...process.env, PGHOST: url.hostname, PGPORT: url.port || '5432', PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: url.pathname.slice(1), PGSSLMODE: url.searchParams.get('sslmode') ?? 'prefer' };
  const restore = spawnSync('pg_restore', ['--clean', '--if-exists', '--no-owner', '--no-privileges', '--exit-on-error', '--dbname', env.PGDATABASE!, path.join(root, 'database.dump')], { env, stdio: 'inherit' });
  if (restore.status !== 0) throw new Error(`pg_restore failed with status ${restore.status}`);
  const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8')) as Manifest;
  for (const object of manifest.objects) {
    const segments = object.key.split('/');
    if (!/^[a-z0-9.-]+$/i.test(object.bucket) || segments.some(segment => !segment || segment === '.' || segment === '..' || segment.includes('\\') || segment.includes(':'))) throw new Error('Unsafe object path in backup manifest');
    const digest = createHash('sha256');
    let bytes = 0;
    for await (const chunk of createReadStream(path.join(root, 'objects', object.bucket, ...segments))) {
      digest.update(chunk);
      bytes += chunk.length;
    }
    if (bytes !== object.bytes || digest.digest('hex') !== object.sha256) throw new Error(`Object checksum mismatch: ${object.bucket}/${object.key}`);
  }
  process.stdout.write(`Restore verified: database restored and ${manifest.objects.length} object checksums matched.\n`);
}

void run().catch(error => { process.stderr.write(`Restore verification failed: ${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; });
