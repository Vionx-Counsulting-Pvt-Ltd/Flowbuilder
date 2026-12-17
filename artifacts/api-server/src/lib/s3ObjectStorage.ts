import { randomUUID } from "crypto";
import { PassThrough, Readable } from "stream";
import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  type HeadObjectCommandOutput,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  parseObjectPath,
  publicSearchPaths,
  safePublicPath,
  tenantObjectPath,
  UPLOAD_URL_TTL_SECONDS,
  type ObjectStorageBackend,
  type StoredFile,
} from "./storagePaths";

/**
 * Amazon S3 storage.
 *
 * Credentials come from the standard AWS chain (the ECS task role in AWS,
 * or AWS_PROFILE / AWS_ACCESS_KEY_ID locally). The region comes from
 * AWS_REGION. Bucket and prefix come from PRIVATE_OBJECT_DIR and
 * PUBLIC_OBJECT_SEARCH_PATHS, in "/<bucket>/<prefix>" form. Set S3_ENDPOINT
 * to use an S3-compatible store such as a local S3-compatible store.
 */
export function createS3Client(): S3Client {
  const endpoint = process.env.S3_ENDPOINT?.trim() || undefined;
  return new S3Client({
    // For local development against a local S3-compatible store (see docker-compose.yml).
    endpoint,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true" || Boolean(endpoint),
    // Without this, newer SDK versions add a checksum to presigned PUT URLs
    // that a plain browser upload cannot satisfy, and uploads fail.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}

export class S3ObjectStorage implements ObjectStorageBackend {
  constructor(private readonly client: S3Client = createS3Client()) {}

  async createTenantUpload(tenantId: string): Promise<{ uploadURL: string; fileId: string }> {
    const fileId = randomUUID();
    const { bucketName, objectName } = parseObjectPath(tenantObjectPath(tenantId, fileId));
    // Content-Type is left out of the signature so the browser's own
    // Content-Type header is accepted and stored with the object.
    const uploadURL = await getSignedUrl(
      this.client,
      new PutObjectCommand({ Bucket: bucketName, Key: objectName }),
      { expiresIn: UPLOAD_URL_TTL_SECONDS },
    );
    return { uploadURL, fileId };
  }

  async getTenantFile(tenantId: string, fileId: string): Promise<StoredFile | null> {
    const { bucketName, objectName } = parseObjectPath(tenantObjectPath(tenantId, fileId));
    return this.find(bucketName, objectName);
  }

  async searchPublicObject(filePath: string): Promise<StoredFile | null> {
    const safePath = safePublicPath(filePath);
    for (const searchPath of publicSearchPaths()) {
      const { bucketName, objectName } = parseObjectPath(
        `${searchPath.replace(/\/+$/, "")}/${safePath}`,
      );
      const file = await this.find(bucketName, objectName);
      if (file) return file;
    }
    return null;
  }

  private async find(bucket: string, key: string): Promise<StoredFile | null> {
    let head: HeadObjectCommandOutput;
    try {
      head = await this.client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
    return new S3StoredFile(this.client, bucket, key, head);
  }
}

class S3StoredFile implements StoredFile {
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
    private readonly key: string,
    private readonly head: HeadObjectCommandOutput,
  ) {}

  async getMetadata(): Promise<[{ size?: string | number; contentType?: string }]> {
    return [{ size: this.head.ContentLength, contentType: this.head.ContentType }];
  }

  /** Returns a stream at once and fills it as S3 responds, like the GCS File API. */
  createReadStream(): Readable {
    const output = new PassThrough();
    this.client
      .send(new GetObjectCommand({ Bucket: this.bucket, Key: this.key }))
      .then((response) => {
        const body = response.Body;
        if (!(body instanceof Readable)) {
          throw new Error("S3 returned an object body that is not a stream.");
        }
        body.on("error", (error) => output.destroy(error));
        body.pipe(output);
      })
      .catch((error: unknown) => {
        output.destroy(error instanceof Error ? error : new Error(String(error)));
      });
    return output;
  }
}

function isNotFound(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, $metadata } = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return name === "NotFound" || name === "NoSuchKey" || $metadata?.httpStatusCode === 404;
}
