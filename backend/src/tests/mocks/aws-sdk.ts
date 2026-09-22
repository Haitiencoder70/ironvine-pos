export class S3Client {
  send = jest.fn(async () => ({}));
}
export class PutObjectCommand { constructor(public readonly input: unknown) {} }
export class DeleteObjectCommand { constructor(public readonly input: unknown) {} }
