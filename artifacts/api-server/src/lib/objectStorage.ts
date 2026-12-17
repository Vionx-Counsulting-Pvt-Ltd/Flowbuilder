import { randomUUID } from "crypto";
import { Storage } from "@google-cloud/storage";
import { S3ObjectStorage } from "./s3ObjectStorage";
import {
  parseObjectPath,
  publicSearchPaths,
  safePublicPath,
  tenantObjectPath,
  UPLOAD_URL_TTL_SECONDS,
  type ObjectStorageBackend,
  type StoredFile,
} from "./storagePaths";

export type { ObjectStorageBackend, StoredFile } from "./storagePaths";

const SIDECAR = "http://127.0.0.1:1106";

const client = new Storage({
  credentials: {
    audience: "replit",
    subject_token_type: "access_token",
    token_url: `${SIDECAR}/token`,
    type: "external_account",
    credential_source: {
      url: `${SIDECAR}/credential`,
      format: {
        type: "json",
        subject_token_field_name: "access_token",
      },
    },
    universe_domain: "googleapis.com",
  },
  projectId: "",
});

async function signPutUrl(bucketName: string, objectName: string): Promise<string> {
  const response = await fetch(`${SIDECAR}/object-storage/signed-object-url`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      bucket_name: bucketName,
      object_name: objectName,
      method: "PUT",
      expires_at: new Date(Date.now() + UPLOAD_URL_TTL_SECONDS * 1000).toISOString(),
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`Could not create upload URL (${response.status}).`);
  }
  const result = (await response.json()) as { signed_url?: string };
  if (!result.signed_url) throw new Error("Upload URL was not returned.");
  return result.signed_url;
}

/** Replit object storage, reached through the Replit sidecar. */
class ReplitObjectStorage implements ObjectStorageBackend {
  async createTenantUpload(tenantId: string): Promise<{
    uploadURL: string;
    fileId: string;
  }> {
    const fileId = randomUUID();
    const { bucketName, objectName } = parseObjectPath(
      tenantObjectPath(tenantId, fileId),
    );
    return {
      uploadURL: await signPutUrl(bucketName, objectName),
      fileId,
    };
  }

  async getTenantFile(
    tenantId: string,
    fileId: string,
  ): Promise<StoredFile | null> {
    const { bucketName, objectName } = parseObjectPath(
      tenantObjectPath(tenantId, fileId),
    );
    const file = client.bucket(bucketName).file(objectName);
    const [exists] = await file.exists();
    return exists ? file : null;
  }

  async searchPublicObject(filePath: string): Promise<StoredFile | null> {
    const safePath = safePublicPath(filePath);
    for (const searchPath of publicSearchPaths()) {
      const { bucketName, objectName } = parseObjectPath(
        `${searchPath.replace(/\/+$/, "")}/${safePath}`,
      );
      const file = client.bucket(bucketName).file(objectName);
      const [exists] = await file.exists();
      if (exists) return file;
    }
    return null;
  }
}

export type StorageProvider = "replit" | "s3";

/**
 * STORAGE_PROVIDER picks where files live. It defaults to "replit", so the
 * Replit workspace and deployment keep working with no new settings. AWS
 * deployments set STORAGE_PROVIDER=s3.
 */
export function storageProvider(): StorageProvider {
  const value = (process.env.STORAGE_PROVIDER ?? "replit").trim().toLowerCase();
  if (value === "" || value === "replit") return "replit";
  if (value === "s3") return "s3";
  throw new Error(`Unknown STORAGE_PROVIDER "${value}". Use "replit" or "s3".`);
}

export class ObjectStorageService implements ObjectStorageBackend {
  private backend: ObjectStorageBackend | undefined;

  private get impl(): ObjectStorageBackend {
    this.backend ??= storageProvider() === "s3"
      ? new S3ObjectStorage()
      : new ReplitObjectStorage();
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
