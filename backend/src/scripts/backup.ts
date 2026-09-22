import 'dotenv/config';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, open, readFile, stat, writeFile } from 'node:fs/promises';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client, UploadPartCommand } from '@aws-sdk/client-s3';

interface ObjectRecord { bucket: string; key: string; bytes: number; sha256: string }

function objectPath(root: string, bucket: string, key: string): string {
  const segments = key.split('/');
  if (!segments.length || segments.some(segment => !segment || segment === '.' || segment === '..' || segment.includes('\\') || segment.includes(':'))) {
    throw new Error(`Unsafe object key in ${bucket}`);
  }
  return path.join(root, 'objects', bucket, ...segments);
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function databaseEnv(raw: string): NodeJS.ProcessEnv {
  const url = new URL(raw);
  if (url.hostname.includes('pooler')) throw new Error('DIRECT_URL must be the direct database connection, not a pooler');
  return { ...process.env, PGHOST: url.hostname, PGPORT: url.port || '5432', PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: url.pathname.slice(1), PGSSLMODE: url.searchParams.get('sslmode') ?? 'require' };
}

async function backupBucket(client: S3Client, bucket: string, root: string): Promise<ObjectRecord[]> {
  const records: ObjectRecord[] = [];
  let token: string | undefined;
  do {
    const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }));
    for (const entry of page.Contents ?? []) {
      if (!entry.Key) continue;
      const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: entry.Key }));
      if (!response.Body) throw new Error(`Object body missing: ${bucket}/${entry.Key}`);
      const target = objectPath(root, bucket, entry.Key);
      await mkdir(path.dirname(target), { recursive: true });
      const digest = createHash('sha256');
      let bytes = 0;
      const countAndHash = new Transform({ transform(chunk: Buffer, _encoding, done) {
        bytes += chunk.length;
        digest.update(chunk);
        done(null, chunk);
      } });
      await pipeline(response.Body as unknown as Readable, countAndHash, createWriteStream(target));
      records.push({ bucket, key: entry.Key, bytes, sha256: digest.digest('hex') });
    }
    token = page.NextContinuationToken;
  } while (token);
  return records;
}

async function uploadArchive(client: S3Client, bucket: string, key: string, filename: string): Promise<void> {
  const size = (await stat(filename)).size;
  const partSize = 8 * 1024 * 1024;
  if (size <= partSize) {
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: await readFile(filename), ContentType: 'application/gzip' }));
    return;
  }
  const started = await client.send(new CreateMultipartUploadCommand({ Bucket: bucket, Key: key, ContentType: 'application/gzip' }));
  if (!started.UploadId) throw new Error('Backup multipart upload did not return an upload ID');
  const file = await open(filename, 'r');
  let completed = false;
  try {
    const parts: { ETag: string; PartNumber: number }[] = [];
    let position = 0;
    while (position < size) {
      const buffer = Buffer.allocUnsafe(Math.min(partSize, size - position));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
      if (bytesRead !== buffer.length) throw new Error('Backup archive changed during upload');
      const partNumber = parts.length + 1;
      const uploaded = await client.send(new UploadPartCommand({ Bucket: bucket, Key: key, UploadId: started.UploadId, PartNumber: partNumber, Body: buffer }));
      if (!uploaded.ETag) throw new Error(`Backup part ${partNumber} has no ETag`);
      parts.push({ ETag: uploaded.ETag, PartNumber: partNumber });
      position += bytesRead;
    }
    await client.send(new CompleteMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: started.UploadId, MultipartUpload: { Parts: parts } }));
    completed = true;
  } finally {
    await file.close();
    if (!completed) await client.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: started.UploadId })).catch(() => undefined);
  }
}

async function run(): Promise<void> {
  const directUrl = required('DIRECT_URL');
  const endpoint = required('S3_ENDPOINT');
  const credentials = { accessKeyId: required('S3_ACCESS_KEY'), secretAccessKey: required('S3_SECRET_KEY') };
  const region = process.env['S3_REGION'] ?? 'us-east-1';
  const publicBucket = required('S3_BUCKET');
  const privateBucket = required('S3_PRIVATE_BUCKET');
  const backupBucketName = required('BACKUP_BUCKET');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const root = path.resolve(process.cwd(), 'tmp', 'backups', stamp);
  await mkdir(root, { recursive: true });

  const dump = spawnSync('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', '--file', path.join(root, 'database.dump')], { env: databaseEnv(directUrl), stdio: 'inherit' });
  if (dump.status !== 0) throw new Error(`pg_dump failed with status ${dump.status}`);

  const storage = new S3Client({ region, endpoint, credentials });
  const objects = [...await backupBucket(storage, publicBucket, root), ...await backupBucket(storage, privateBucket, root)];
  await writeFile(path.join(root, 'manifest.json'), JSON.stringify({ createdAt: new Date().toISOString(), database: 'database.dump', objects }, null, 2));

  const archive = `${root}.tar.gz`;
  const tar = spawnSync('tar', ['-czf', archive, '-C', root, '.'], { stdio: 'inherit' });
  if (tar.status !== 0) throw new Error(`tar failed with status ${tar.status}`);
  await uploadArchive(storage, backupBucketName, `${stamp}.tar.gz`, archive);
  process.stdout.write(`Backup complete: ${objects.length} objects and PostgreSQL dump uploaded as ${stamp}.tar.gz\n`);
}

void run().catch(error => { process.stderr.write(`Backup failed: ${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; });
