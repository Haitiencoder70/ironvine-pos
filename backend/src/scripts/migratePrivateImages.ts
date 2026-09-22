import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && '$metadata' in error
    && (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404;
}

function publicKey(url: string, bases: string[]): string {
  const base = bases.find(value => url.startsWith(`${value.replace(/\/$/, '')}/`));
  if (!base) throw new Error(`Unrecognized legacy image URL: ${url}`);
  const key = decodeURIComponent(url.slice(base.replace(/\/$/, '').length + 1).split('?')[0] ?? '');
  if (!key || key.startsWith('/') || key.split('/').some(segment => !segment || segment === '.' || segment === '..')) throw new Error('Unsafe legacy image key');
  return key;
}

async function run(): Promise<void> {
  const directUrl = required('DIRECT_URL');
  if (new URL(directUrl).hostname.includes('pooler')) throw new Error('DIRECT_URL must use the direct database connection');
  const publicBucket = required('S3_BUCKET');
  const privateBucket = required('S3_PRIVATE_BUCKET');
  if (publicBucket === privateBucket) throw new Error('The private bucket must be separate from the public bucket');
  const region = process.env['S3_REGION'] ?? 'us-east-1';
  const endpoint = required('S3_ENDPOINT');
  const bases = [process.env['LEGACY_PUBLIC_URL_BASE'], process.env['S3_PUBLIC_URL'], endpoint,
    `https://${publicBucket}.s3.${region}.amazonaws.com`].filter((value): value is string => !!value);
  const apply = process.argv.includes('--apply');
  const db = new PrismaClient({ datasources: { db: { url: directUrl } } });
  const storage = new S3Client({ region, endpoint, credentials: { accessKeyId: required('S3_ACCESS_KEY'), secretAccessKey: required('S3_SECRET_KEY') } });

  async function readObject(bucket: string, key: string): Promise<{ body: Buffer; contentType: string } | null> {
    try {
      const response = await storage.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!response.Body) throw new Error(`Object has no body: ${bucket}/${key}`);
      return { body: Buffer.from(await response.Body.transformToByteArray()), contentType: response.ContentType ?? 'application/octet-stream' };
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async function privateBytes(key: string): Promise<number> {
    const source = await readObject(publicBucket, key);
    if (!source) {
      const existing = await storage.send(new HeadObjectCommand({ Bucket: privateBucket, Key: key }));
      if (existing.ContentLength === undefined) throw new Error(`Private object has no size: ${key}`);
      return existing.ContentLength;
    }
    let privateObject = await readObject(privateBucket, key);
    if (!privateObject) {
      await storage.send(new PutObjectCommand({ Bucket: privateBucket, Key: key, Body: source.body, ContentType: source.contentType }));
      privateObject = await readObject(privateBucket, key);
    }
    if (!privateObject || !privateObject.body.equals(source.body)) throw new Error(`Private copy verification failed: ${key}`);
    return source.body.length;
  }

  try {
    const images = await db.image.findMany({ where: { entityType: 'order' }, orderBy: { id: 'asc' } });
    process.stdout.write(`${images.length} order images require private-bucket verification. ${apply ? 'Applying migration.' : 'Dry run; use --apply after a verified backup and maintenance window.'}\n`);
    for (const image of images) {
      const key = image.storageKey ?? publicKey(image.url, bases);
      const thumbnailKey = image.thumbnailStorageKey ?? (image.thumbnailUrl ? publicKey(image.thumbnailUrl, bases) : null);
      if (!apply) { process.stdout.write(`${image.id}: ${key}${thumbnailKey ? `, ${thumbnailKey}` : ''}\n`); continue; }
      const mainBytes = await privateBytes(key);
      const thumbnailBytes = thumbnailKey ? await privateBytes(thumbnailKey) : 0;
      await db.image.update({ where: { id: image.id }, data: {
        storageKey: key,
        thumbnailStorageKey: thumbnailKey,
        storedBytes: mainBytes + thumbnailBytes,
        url: `/api/images/content/${image.id}`,
        thumbnailUrl: thumbnailKey ? `/api/images/content/${image.id}?variant=thumbnail` : null,
      } });
      for (const sourceKey of new Set([key, thumbnailKey].filter((value): value is string => !!value))) {
        await storage.send(new DeleteObjectCommand({ Bucket: publicBucket, Key: sourceKey }));
        try {
          await storage.send(new HeadObjectCommand({ Bucket: publicBucket, Key: sourceKey }));
          throw new Error(`Public image still accessible after deletion: ${sourceKey}`);
        } catch (error) {
          if (!isMissing(error)) throw error;
        }
      }
      process.stdout.write(`${image.id}: private copy verified, public objects removed\n`);
    }
  } finally {
    await db.$disconnect();
    storage.destroy();
  }
}

void run().catch(error => { process.stderr.write(`Private image migration failed: ${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; });
