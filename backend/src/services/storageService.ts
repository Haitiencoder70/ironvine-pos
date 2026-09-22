import { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { logger } from '../lib/logger';
import { AppError } from '../middleware/errorHandler';
import { env } from '../config/env';

// ─── Configuration ────────────────────────────────────────────────────────────────

const S3_BUCKET = env.S3_BUCKET;
const S3_PRIVATE_BUCKET = env.S3_PRIVATE_BUCKET;
const S3_REGION = env.S3_REGION;
const S3_ACCESS_KEY = env.S3_ACCESS_KEY;
const S3_SECRET_KEY = env.S3_SECRET_KEY;
const S3_ENDPOINT = env.S3_ENDPOINT;
const S3_PUBLIC_URL = env.S3_PUBLIC_URL;

if (!S3_BUCKET || !S3_ACCESS_KEY || !S3_SECRET_KEY) {
  logger.error('S3 configuration is missing. Please check S3_BUCKET, S3_ACCESS_KEY, and S3_SECRET_KEY environment variables.');
}

const s3Client = new S3Client({
  region: S3_REGION,
  endpoint: S3_ENDPOINT,
  credentials: {
    accessKeyId: S3_ACCESS_KEY!,
    secretAccessKey: S3_SECRET_KEY!,
  },
});

// ─── Service ──────────────────────────────────────────────────────────────────────

export interface StoredObject { key: string; url: string | null; bytes: number }

export async function uploadFile(
  path: string,
  buffer: Buffer,
  contentType: string,
  visibility: 'public' | 'private' = 'public',
): Promise<StoredObject> {
  try {
    const bucket = visibility === 'private' ? S3_PRIVATE_BUCKET : S3_BUCKET;
    if (!bucket) throw new AppError(503, `${visibility === 'private' ? 'Private' : 'Public'} object storage is not configured`, 'STORAGE_NOT_CONFIGURED');
    await s3Client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: path,
        Body: buffer,
        ContentType: contentType,
        // Make the object public if the bucket doesn't have a public-read policy
        // ACL: 'public-read',
      }),
    );

    const baseUrl = S3_PUBLIC_URL || S3_ENDPOINT || `https://${S3_BUCKET}.s3.${S3_REGION}.amazonaws.com`;
    return { key: path, url: visibility === 'public' ? `${baseUrl}/${path}` : null, bytes: buffer.length };
  } catch (error) {
    logger.error('S3 upload failed', { path, error });
    throw new AppError(500, 'Failed to upload file to storage');
  }
}

export async function deleteFile(keyOrUrl: string, visibility: 'public' | 'private' = 'public'): Promise<void> {
  try {
    const bucket = visibility === 'private' ? S3_PRIVATE_BUCKET : S3_BUCKET;
    if (!bucket) throw new AppError(503, 'Object storage is not configured', 'STORAGE_NOT_CONFIGURED');
    const knownBases = [S3_PUBLIC_URL, S3_ENDPOINT, `https://${S3_BUCKET}.s3.${S3_REGION}.amazonaws.com`].filter((value): value is string => !!value);
    const matchingBase = knownBases.find(base => keyOrUrl.startsWith(`${base}/`));
    const key = matchingBase ? keyOrUrl.slice(matchingBase.length + 1) : keyOrUrl.includes('://') ? '' : keyOrUrl;
    if (!key) throw new AppError(409, 'Legacy object location cannot be deleted safely; migrate its storage key first.', 'STORAGE_KEY_REQUIRED');

    await s3Client.send(
      new DeleteObjectCommand({
        Bucket: bucket,
        Key: key,
      }),
    );
  } catch (error) {
    logger.error('S3 deletion failed', { keyOrUrl, error });
    if (error instanceof AppError) throw error;
    throw new AppError(502, 'Storage deletion failed; the database record was retained.', 'STORAGE_DELETE_FAILED');
  }
}

export async function getSignedObjectUrl(key: string, expiresInSeconds = 300): Promise<string> {
  if (!S3_PRIVATE_BUCKET) throw new AppError(503, 'Private object storage is not configured', 'STORAGE_NOT_CONFIGURED');
  return getSignedUrl(s3Client, new GetObjectCommand({ Bucket: S3_PRIVATE_BUCKET, Key: key }), { expiresIn: expiresInSeconds });
}
