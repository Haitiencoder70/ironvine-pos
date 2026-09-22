import sharp from 'sharp';
import { getPrivateImageContentUrl, uploadImage } from '../services/imageService';

const mockUpload = jest.fn();
const mockFindEntity = jest.fn();
const mockCreateImage = jest.fn();
const mockFindImage = jest.fn();
const mockSign = jest.fn();
jest.mock('../services/storageService', () => ({ uploadFile: (...args: unknown[]) => mockUpload(...args), deleteFile: jest.fn(), getSignedObjectUrl: (...args: unknown[]) => mockSign(...args) }));
jest.mock('../lib/prisma', () => ({ prisma: {
  order: { findFirst: (...args: unknown[]) => mockFindEntity(...args) },
  product: { findFirst: (...args: unknown[]) => mockFindEntity(...args) },
  image: { count: jest.fn().mockResolvedValue(0), create: (...args: unknown[]) => mockCreateImage(...args), findFirst: (...args: unknown[]) => mockFindImage(...args) },
} }));
jest.mock('../lib/logger', () => ({ logger: { info: jest.fn(), error: jest.fn() } }));

test('rejects an image upload for an entity outside the organization before writing storage', async () => {
  mockFindEntity.mockResolvedValue(null);
  const buffer = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer();
  await expect(uploadImage({ organizationId: 'tenant', entityType: 'order', entityId: 'foreign', imageType: 'DESIGN_FILE', buffer, originalName: 'test.png', mimeType: 'image/png', fileSize: buffer.length })).rejects.toMatchObject({ code: 'ENTITY_NOT_FOUND' });
  expect(mockUpload).not.toHaveBeenCalled();
});

test('rejects executable text disguised as SVG instead of storing client-provided bytes', async () => {
  mockFindEntity.mockResolvedValue({ id: 'order' });
  await expect(uploadImage({ organizationId: 'tenant', entityType: 'order', entityId: 'order', imageType: 'DESIGN_FILE', buffer: Buffer.from('<html><script>alert(1)</script></html>'), originalName: 'evil.svg', mimeType: 'image/svg+xml', fileSize: 10 })).rejects.toMatchObject({ code: 'INVALID_IMAGE' });
  expect(mockUpload).not.toHaveBeenCalled();
});

test('signs private content only after finding the order image in the current tenant', async () => {
  mockFindImage.mockResolvedValueOnce(null).mockResolvedValueOnce({ storageKey: 'private/full', thumbnailStorageKey: 'private/thumb' });
  await expect(getPrivateImageContentUrl('tenant', 'other-image', 'full')).rejects.toMatchObject({ code: 'IMAGE_NOT_FOUND' });
  expect(mockSign).not.toHaveBeenCalled();
  mockSign.mockResolvedValueOnce('https://signed.example/thumb');
  await expect(getPrivateImageContentUrl('tenant', 'own-image', 'thumbnail')).resolves.toBe('https://signed.example/thumb');
  expect(mockFindImage).toHaveBeenLastCalledWith({ where: { id: 'own-image', organizationId: 'tenant', entityType: 'order' } });
  expect(mockSign).toHaveBeenCalledWith('private/thumb');
});
