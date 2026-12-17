import { S3ObjectStorage } from "./s3ObjectStorage";
import type { ObjectStorageBackend } from "./storagePaths";

export type { ObjectStorageBackend, StoredFile } from "./storagePaths";

/**
 * File storage for tenant uploads and public objects, backed by Amazon S3
 * (or an S3-compatible store such as a local S3-compatible store for local development).
 * The S3 client is created on first use, so importing this module needs no
 * AWS settings (tests rely on that).
 */
export class ObjectStorageService implements ObjectStorageBackend {
  private backend: ObjectStorageBackend | undefined;

  private get impl(): ObjectStorageBackend {
    this.backend ??= new S3ObjectStorage();
    return this.backend;
  }

  createTenantUpload(tenantId: string) {
    return this.impl.createTenantUpload(tenantId);
  }

  getTenantFile(tenantId: string, fileId: string) {
    return this.impl.getTenantFile(tenantId, fileId);
  }

  searchPublicObject(filePath: string) {
    return this.impl.searchPublicObject(filePath);
  }
}
