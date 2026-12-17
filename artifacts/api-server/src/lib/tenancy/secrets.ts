import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// Company database passwords are stored encrypted (AES-256-GCM) in the
// platform database. The key comes from TENANT_DB_SECRET_KEY: 32 random
// bytes, base64-encoded (generate with `openssl rand -base64 32`).

export class TenancyConfigError extends Error {}

function secretKey(): Buffer {
  const raw = process.env.TENANT_DB_SECRET_KEY?.trim();
  if (!raw) {
    throw new TenancyConfigError(
      "TENANT_DB_SECRET_KEY is not set, so company database passwords cannot be stored or read.",
    );
  }
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new TenancyConfigError(
      "TENANT_DB_SECRET_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32).",
    );
  }
  return key;
}

export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secretKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), ciphertext.toString("base64url")].join(".");
}

export function decryptSecret(encrypted: string): string {
  const [version, iv, tag, ciphertext] = encrypted.split(".");
  if (version !== "v1" || !iv || !tag || ciphertext === undefined) {
    throw new TenancyConfigError("A stored company database password has an unknown format.");
  }
  const decipher = createDecipheriv("aes-256-gcm", secretKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

// URL- and SQL-literal-safe (base64url alphabet only), 192 bits of entropy.
export function generateDatabasePassword(): string {
  return randomBytes(24).toString("base64url");
}
