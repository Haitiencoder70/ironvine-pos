import { Image, ImageType, GarmentType } from '@prisma/client';
import { uploadFile, deleteFile, getSignedObjectUrl } from './storageService';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { prisma } from '../lib/prisma';
import { logger } from '../lib/logger';
import { AppError } from '../middleware/errorHandler';
import { env } from '../config/env';
import {
  validateImageFile,
  generateColoredPlaceholder,
} from '../utils/imageProcessing';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface UploadImageInput {
  organizationId: string;
  buffer: Buffer;
  originalName: string;
  mimeType: string;
  fileSize: number;
  imageType: ImageType;
  entityType: string;
  entityId: string;
  alt?: string;
  caption?: string;
  designPlacement?: string;
  createdBy?: string;
}

export interface ImageWithMeta extends Image {
  placeholderSvg?: string;
}

// ─── Upload ───────────────────────────────────────────────────────────────────

export async function uploadImage(input: UploadImageInput): Promise<Image> {
  const {
    organizationId,
    buffer,
    originalName,
    mimeType,
    imageType,
    entityType,
    entityId,
    alt,
    caption,
    designPlacement,
    createdBy,
  } = input;

  validateImageFile(mimeType, buffer.length);
  await assertEntityOwnership(organizationId, entityType, entityId);

  let metadata: { format?: string; width?: number; height?: number };
  try {
    metadata = await sharp(buffer, { limitInputPixels: 40_000_000 }).metadata();
  } catch {
    throw new AppError(400, 'The uploaded bytes are not a valid supported image.', 'INVALID_IMAGE');
  }
  if (!metadata.format || !['jpeg', 'png', 'webp', 'svg'].includes(metadata.format)) {
    throw new AppError(400, 'The uploaded bytes are not a valid supported image.', 'INVALID_IMAGE');
  }
  const width = metadata.width;
  const height = metadata.height;
  const optimizedBuffer = await sharp(buffer, { limitInputPixels: 40_000_000 }).rotate().resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true }).webp({ quality: 86 }).toBuffer();
  const thumbBuffer = await sharp(optimizedBuffer).resize({ width: 400, height: 400, fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
  const isPrivate = entityType === 'order';
  const visibility = isPrivate ? 'private' as const : 'public' as const;
  const imageId = randomUUID();
  const mainPath = buildStoragePath(organizationId, entityType, entityId, imageId, 'full');
  const thumbPath = buildStoragePath(organizationId, entityType, entityId, imageId, 'thumb');
  let mainObject: Awaited<ReturnType<typeof uploadFile>> | undefined;
  let thumbObject: Awaited<ReturnType<typeof uploadFile>> | undefined;

  try {
    mainObject = await uploadFile(mainPath, optimizedBuffer, 'image/webp', visibility);
    thumbObject = await uploadFile(thumbPath, thumbBuffer, 'image/webp', visibility);
  } catch (error) {
    if (mainObject) await deleteFile(mainObject.key, visibility).catch(() => undefined);
    throw error;
  }

  // Determine display order (append after existing images for this entity)
  const existingCount = await prisma.image.count({
    where: { organizationId, entityType, entityId },
  });

  // First image for entity is primary by default
  const isPrimary = existingCount === 0;

  try {
    const image = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId} FOR UPDATE`;
      const org = await tx.organization.findUnique({ where: { id: organizationId }, select: { storageLimit: true } });
      if (!org) throw new AppError(404, 'Organization not found', 'ORG_NOT_FOUND');
      const [usage] = await tx.$queryRaw<Array<{ bytes: bigint }>>`
        SELECT COALESCE(SUM(CASE WHEN "storedBytes" > 0 THEN "storedBytes" ELSE "fileSize" END), 0)::bigint AS bytes
        FROM images WHERE "organizationId" = ${organizationId}
      `;
      const storedBytes = mainObject!.bytes + thumbObject!.bytes;
      if (env.DEPLOYMENT_PROFILE === 'saas' && Number(usage?.bytes ?? 0) + storedBytes > org.storageLimit) {
        throw new AppError(402, 'Storage quota exceeded. Delete files or upgrade your plan.', 'STORAGE_LIMIT_REACHED');
      }
      return tx.image.create({ data: {
      id: imageId,
      organizationId,
      url: isPrivate ? `/api/images/content/${imageId}` : mainObject!.url!,
      thumbnailUrl: isPrivate ? `/api/images/content/${imageId}?variant=thumbnail` : thumbObject!.url!,
      storageKey: mainObject!.key,
      thumbnailStorageKey: thumbObject!.key,
      storedBytes,
      fileName: originalName,
      fileSize: buffer.length,
      mimeType: 'image/webp',
      width,
      height,
      imageType,
      entityType,
      entityId,
      alt,
      caption,
      displayOrder: existingCount,
      isPrimary,
      designPlacement,
      createdBy,
    } });
    });

    logger.info('Image uploaded', { imageId: image.id, organizationId, entityType, entityId });
    return isPrivate ? withSignedUrls(image) : image;
  } catch (error) {
    await Promise.allSettled([deleteFile(mainObject.key, visibility), deleteFile(thumbObject.key, visibility)]);
    throw error;
  }
}

// ─── Delete ───────────────────────────────────────────────────────────────────

export async function deleteImage(organizationId: string, imageId: string): Promise<void> {
  const image = await prisma.image.findFirst({
    where: { id: imageId, organizationId },
  });

  if (!image) {
    throw new AppError(404, 'Image not found');
  }

  // Delete from storage
  const mainVisibility = image.entityType === 'order' && image.storageKey ? 'private' as const : 'public' as const;
  await deleteFile(image.storageKey ?? image.url, mainVisibility);
  if (image.thumbnailStorageKey || image.thumbnailUrl) {
    const thumbnailVisibility = image.entityType === 'order' && image.thumbnailStorageKey ? 'private' as const : 'public' as const;
    await deleteFile(image.thumbnailStorageKey ?? image.thumbnailUrl!, thumbnailVisibility);
  }

  await prisma.image.delete({ where: { id: imageId } });

  // If deleted image was primary, promote the next image
  if (image.isPrimary) {
    const next = await prisma.image.findFirst({
      where: { organizationId, entityType: image.entityType, entityId: image.entityId },
      orderBy: { displayOrder: 'asc' },
    });
    if (next) {
      await prisma.image.update({ where: { id: next.id }, data: { isPrimary: true } });
    }
  }

  logger.info('Image deleted', { imageId, organizationId });
}

// ─── Fetch ────────────────────────────────────────────────────────────────────

export async function getImagesForEntity(
  organizationId: string,
  entityType: string,
  entityId: string,
): Promise<Image[]> {
  await assertEntityOwnership(organizationId, entityType, entityId);
  const images = await prisma.image.findMany({
    where: { organizationId, entityType, entityId },
    orderBy: [{ isPrimary: 'desc' }, { displayOrder: 'asc' }],
  });
  return Promise.all(images.map(image => image.entityType === 'order' ? withSignedUrls(image) : image));
}

export async function getPrivateImageContentUrl(organizationId: string, imageId: string, variant: 'full' | 'thumbnail'): Promise<string> {
  const image = await prisma.image.findFirst({ where: { id: imageId, organizationId, entityType: 'order' } });
  const key = variant === 'thumbnail' ? image?.thumbnailStorageKey : image?.storageKey;
  if (!key) throw new AppError(404, 'Image not found', 'IMAGE_NOT_FOUND');
  return getSignedObjectUrl(key);
}

// ─── Set Primary ─────────────────────────────────────────────────────────────

export async function setPrimaryImage(organizationId: string, imageId: string): Promise<Image> {
  const image = await prisma.image.findFirst({
    where: { id: imageId, organizationId },
  });

  if (!image) {
    throw new AppError(404, 'Image not found');
  }

  // Clear existing primary for this entity
  await prisma.image.updateMany({
    where: {
      organizationId,
      entityType: image.entityType,
      entityId: image.entityId,
      isPrimary: true,
    },
    data: { isPrimary: false },
  });

  return prisma.image.update({
    where: { id: imageId },
    data: { isPrimary: true },
  });
}

// ─── Reorder ──────────────────────────────────────────────────────────────────

export async function reorderImages(
  organizationId: string,
  imageIds: string[],
): Promise<void> {
  // Verify all images belong to this org
  const images = await prisma.image.findMany({
    where: { id: { in: imageIds }, organizationId },
    select: { id: true },
  });

  if (images.length !== imageIds.length) {
    throw new AppError(400, 'One or more images not found or not accessible');
  }

  await prisma.$transaction(
    imageIds.map((id, index) =>
      prisma.image.update({
        where: { id },
        data: { displayOrder: index },
      }),
    ),
  );
}

// ─── Garment Catalog ─────────────────────────────────────────────────────────

export interface GarmentImageResult {
  frontUrl: string;
  backUrl: string | null;
  mockupFrontUrl: string | null;
  source: 'database' | 'placeholder';
}

export async function getGarmentImage(
  brand: string,
  styleNumber: string,
  color: string,
  garmentType: GarmentType,
): Promise<GarmentImageResult> {
  const record = await prisma.garmentImage.findUnique({
    where: { brand_styleNumber_color: { brand, styleNumber, color } },
  });

  if (record) {
    return {
      frontUrl: record.frontUrl,
      backUrl: record.backUrl,
      mockupFrontUrl: record.mockupFrontUrl,
      source: 'database',
    };
  }

  // Fall back to SVG placeholder
  const hexColor = colorNameToHex(color);
  const svg = generateColoredPlaceholder({ garmentType, hexColor, showPrintArea: true });
  const svgDataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;

  return {
    frontUrl: svgDataUrl,
    backUrl: null,
    mockupFrontUrl: svgDataUrl,
    source: 'placeholder',
  };
}

export function getPlaceholderSvg(garmentType: GarmentType, hexColor: string): string {
  return generateColoredPlaceholder({ garmentType, hexColor, showPrintArea: true });
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function buildStoragePath(
  organizationId: string,
  entityType: string,
  entityId: string,
  fileName: string,
  variant: 'full' | 'thumb',
): string {
  return `${organizationId}/${entityType}/${entityId}/${variant}-${fileName}.webp`;
}

async function assertEntityOwnership(organizationId: string, entityType: string, entityId: string): Promise<void> {
  const entity = entityType === 'order'
    ? await prisma.order.findFirst({ where: { id: entityId, organizationId }, select: { id: true } })
    : entityType === 'product'
      ? await prisma.product.findFirst({ where: { id: entityId, organizationId }, select: { id: true } })
      : null;
  if (!entity) throw new AppError(404, 'Upload target not found in this organization.', 'ENTITY_NOT_FOUND');
}

async function withSignedUrls(image: Image): Promise<Image> {
  if (!image.storageKey) return image;
  return {
    ...image,
    url: await getSignedObjectUrl(image.storageKey),
    thumbnailUrl: image.thumbnailStorageKey ? await getSignedObjectUrl(image.thumbnailStorageKey) : null,
  };
}

/**
 * Maps common garment color names to approximate hex values.
 * Used when no stock image is available so the SVG placeholder
 * renders in the correct color.
 */
function colorNameToHex(colorName: string): string {
  const normalized = colorName.toLowerCase().trim();

  const COLOR_MAP: Record<string, string> = {
    black: '#1a1a1a',
    white: '#f5f5f5',
    'off white': '#f0ede4',
    grey: '#9e9e9e',
    gray: '#9e9e9e',
    'dark grey': '#424242',
    'dark gray': '#424242',
    'light grey': '#e0e0e0',
    'light gray': '#e0e0e0',
    red: '#d32f2f',
    'dark red': '#8b0000',
    maroon: '#800000',
    blue: '#1565c0',
    'navy blue': '#0d1b4e',
    navy: '#0d1b4e',
    'royal blue': '#1a47a8',
    'light blue': '#5b9bd5',
    'sky blue': '#87ceeb',
    green: '#2e7d32',
    'dark green': '#1b5e20',
    'forest green': '#2d5a27',
    'lime green': '#8bc34a',
    yellow: '#f9a825',
    gold: '#ffc107',
    orange: '#e65100',
    purple: '#6a1b9a',
    'dark purple': '#4a0080',
    lavender: '#9c89b8',
    pink: '#e91e63',
    'hot pink': '#ff1493',
    brown: '#5d4037',
    tan: '#d2b48c',
    sand: '#c2b280',
    heather: '#b0a4a4',
    'athletic heather': '#c8c4be',
    'heather grey': '#b8b8b8',
    cardinal: '#9b0000',
    kelly: '#4caf50',
    'kelly green': '#4caf50',
  };

  return COLOR_MAP[normalized] ?? '#808080';
}
