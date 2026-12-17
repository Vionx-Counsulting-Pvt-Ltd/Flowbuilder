import type { Readable } from "stream";

/**
 * Shared by the Replit and S3 storage providers. Both use the same settings:
 *   PRIVATE_OBJECT_DIR          "/<bucket>/<prefix>" for tenant uploads
 *   PUBLIC_OBJECT_SEARCH_PATHS  comma-separated "/<bucket>/<prefix>" list
 */

/** The parts of a stored file the routes use. Both providers return this shape. */
export interface StoredFile {
  getMetadata(): Promise<[{ size?: string | number; contentType?: string }, ...unknown[]]>;
  createReadStream(): Readable;
}

export interface ObjectStorageBackend {
  createTenantUpload(tenantId: string): Promise<{ uploadURL: string; fileId: string }>;
  getTenantFile(tenantId: string, fileId: string): Promise<StoredFile | null>;
  searchPublicObject(filePath: string): Promise<StoredFile | null>;
}

export function parseObjectPath(path: string): {
  bucketName: string;
  objectName: string;
} {
  const parts = path.split("/").filter(Boolean);
  if (parts.length < 2) {
    throw new Error("Invalid object storage path.");
  }
  return { bucketName: parts[0], objectName: parts.slice(1).join("/") };
}

function privateObjectDir(): string {
  const directory = process.env.PRIVATE_OBJECT_DIR?.trim();
  if (!directory) {
    throw new Error("Private object storage is not configured.");
  }
  return directory.replace(/\/+$/, "");
}

export function tenantObjectPath(tenantId: string, fileId: string): string {
  return `${privateObjectDir()}/tenants/${tenantId}/uploads/${fileId}`;
}

export function safePublicPath(filePath: string): string {
  return filePath
    .split("/")
    .filter((part) => part && part !== "." && part !== "..")
    .join("/");
}

export function publicSearchPaths(): string[] {
  return (process.env.PUBLIC_OBJECT_SEARCH_PATHS ?? "")
    .split(",")
    .map((path) => path.trim())
    .filter(Boolean);
}

/** Upload URLs stay valid for 15 minutes, as before. */
export const UPLOAD_URL_TTL_SECONDS = 15 * 60;
