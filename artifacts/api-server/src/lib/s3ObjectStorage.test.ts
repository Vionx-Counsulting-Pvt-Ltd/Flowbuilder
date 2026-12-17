import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { GetObjectCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { S3ObjectStorage } from "./s3ObjectStorage";
import { S3ObjectStorage as _S3, createS3Client } from "./s3ObjectStorage";
import { ObjectStorageService } from "./objectStorage";

const tenantId = "tenant-1";

function withEnv(t: test.TestContext, values: Record<string, string | undefined>) {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function realClient() {
  return new S3Client({
    region: "ap-southeast-1",
    credentials: { accessKeyId: "AKIATESTKEY", secretAccessKey: "test-secret" },
    requestChecksumCalculation: "WHEN_REQUIRED",
  });
}

function fakeClient(objects: Record<string, { body: string; contentType: string }>) {
  const calls: string[] = [];
  const client = {
    async send(command: unknown) {
      if (command instanceof HeadObjectCommand) {
        const key = `${command.input.Bucket}/${command.input.Key}`;
        calls.push(`head ${key}`);
        const object = objects[key];
        if (!object) {
          throw Object.assign(new Error("NotFound"), { name: "NotFound", $metadata: { httpStatusCode: 404 } });
        }
        return { ContentLength: Buffer.byteLength(object.body), ContentType: object.contentType };
      }
      if (command instanceof GetObjectCommand) {
        const key = `${command.input.Bucket}/${command.input.Key}`;
        calls.push(`get ${key}`);
        return { Body: Readable.from([Buffer.from(objects[key].body)]) };
      }
      throw new Error("Unexpected command");
    },
  };
  return { client: client as unknown as S3Client, calls };
}

async function readAll(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

test("upload URL is a presigned S3 PUT under the tenant prefix, without a checksum requirement", async (t) => {
  withEnv(t, { PRIVATE_OBJECT_DIR: "/flowbuilder-uploads/private/" });
  const storage = new S3ObjectStorage(realClient());
  const { uploadURL, fileId } = await storage.createTenantUpload(tenantId);
  const url = new URL(uploadURL);

  assert.match(fileId, /^[0-9a-f-]{36}$/);
  assert.equal(url.hostname, "flowbuilder-uploads.s3.ap-southeast-1.amazonaws.com");
  assert.equal(url.pathname, `/private/tenants/${tenantId}/uploads/${fileId}`);
  assert.equal(url.searchParams.get("X-Amz-Expires"), "900");
  assert.equal(url.searchParams.get("X-Amz-SignedHeaders"), "host");
  assert.equal(url.searchParams.has("x-amz-checksum-crc32"), false);
  assert.equal(url.searchParams.has("x-amz-sdk-checksum-algorithm"), false);
});

test("tenant file lookup returns metadata and streams the object body", async (t) => {
  withEnv(t, { PRIVATE_OBJECT_DIR: "/flowbuilder-uploads/private" });
  const fileId = "0a332c3e-84cb-4b52-b582-1eb5638cf0c9";
  const key = `flowbuilder-uploads/private/tenants/${tenantId}/uploads/${fileId}`;
  const { client, calls } = fakeClient({ [key]: { body: "hello", contentType: "text/plain" } });
  const storage = new S3ObjectStorage(client);

  const file = await storage.getTenantFile(tenantId, fileId);
  assert.ok(file);
  const [metadata] = await file.getMetadata();
  assert.deepEqual(metadata, { size: 5, contentType: "text/plain" });
  assert.equal(await readAll(file.createReadStream()), "hello");
  assert.deepEqual(calls, [`head ${key}`, `get ${key}`]);
});

test("missing tenant file returns null instead of throwing", async (t) => {
  withEnv(t, { PRIVATE_OBJECT_DIR: "/flowbuilder-uploads/private" });
  const { client } = fakeClient({});
  const storage = new S3ObjectStorage(client);
  assert.equal(await storage.getTenantFile(tenantId, "0a332c3e-84cb-4b52-b582-1eb5638cf0c9"), null);
});

test("public object search tries each path in order and strips path traversal", async (t) => {
  withEnv(t, { PUBLIC_OBJECT_SEARCH_PATHS: "/assets-a/public, /assets-b/public/" });
  const { client, calls } = fakeClient({
    "assets-b/public/logos/logo.png": { body: "png", contentType: "image/png" },
  });
  const storage = new S3ObjectStorage(client);

  const file = await storage.searchPublicObject("../logos/./logo.png");
  assert.ok(file);
  assert.deepEqual(calls, ["head assets-a/public/logos/logo.png", "head assets-b/public/logos/logo.png"]);
});

test("S3_ENDPOINT points uploads at a local S3-compatible store", async (t) => {
  withEnv(t, { S3_ENDPOINT: "http://localhost:9000", PRIVATE_OBJECT_DIR: "/flowbuilder-uploads/private", AWS_REGION: "us-east-1", AWS_ACCESS_KEY_ID: "local", AWS_SECRET_ACCESS_KEY: "local" });
  const { uploadURL, fileId } = await new _S3(createS3Client()).createTenantUpload(tenantId);
  assert.ok(uploadURL.startsWith(`http://localhost:9000/flowbuilder-uploads/private/tenants/${tenantId}/uploads/${fileId}?`));
});

test("object storage service creates presigned S3 upload URLs", async (t) => {
  withEnv(t, { S3_ENDPOINT: undefined, PRIVATE_OBJECT_DIR: "/flowbuilder-uploads/private", AWS_REGION: "ap-southeast-1", AWS_ACCESS_KEY_ID: "AKIATESTKEY", AWS_SECRET_ACCESS_KEY: "test-secret" });
  const { uploadURL } = await new ObjectStorageService().createTenantUpload(tenantId);
  assert.match(uploadURL, /^https:\/\/flowbuilder-uploads\.s3\.ap-southeast-1\.amazonaws\.com\//);
});
