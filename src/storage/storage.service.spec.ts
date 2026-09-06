import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalObjectStorage, S3ObjectStorage } from "./storage.service";

describe("LocalObjectStorage", () => {
  let rootDir: string;
  const previousDir = process.env.STORAGE_LOCAL_DIR;
  const previousOrigin = process.env.API_PUBLIC_ORIGIN;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "camera-rental-media-"));
    process.env.STORAGE_LOCAL_DIR = rootDir;
    process.env.API_PUBLIC_ORIGIN = "http://api.test/api/v1";
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
    if (previousDir === undefined) delete process.env.STORAGE_LOCAL_DIR;
    else process.env.STORAGE_LOCAL_DIR = previousDir;
    if (previousOrigin === undefined) delete process.env.API_PUBLIC_ORIGIN;
    else process.env.API_PUBLIC_ORIGIN = previousOrigin;
  });

  it("creates a constrained local upload and serves the stored bytes", async () => {
    const storage = new LocalObjectStorage();
    const presigned = await storage.presignUpload({ equipmentId: "equipment_sony_a7iv", contentType: "image/jpeg" });

    expect(presigned.uploadUrl).toBe(`http://api.test/api/v1/admin/equipment/equipment_sony_a7iv/images/upload/${presigned.uploadId}`);
    expect(presigned.uploadUrl).not.toContain("example.invalid");
    expect(presigned.storageKey).toMatch(/^equipment\/equipment_sony_a7iv\/.+\.jpg$/);

    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01, 0x02]);
    expect(await storage.completeUpload({ equipmentId: "equipment_sony_a7iv", uploadId: presigned.uploadId, contentType: "image/jpeg", body: bytes })).toEqual({ storageKey: presigned.storageKey });
    await expect(storage.read(presigned.storageKey)).resolves.toEqual({ body: bytes, contentType: "image/jpeg" });
    expect(storage.publicUrl(presigned.storageKey)).toBe(`http://api.test/api/v1/media/${encodeURIComponent(presigned.storageKey)}`);
    await storage.remove(presigned.storageKey);
    await expect(storage.read(presigned.storageKey)).rejects.toMatchObject({ response: expect.objectContaining({ code: "MEDIA_NOT_FOUND" }) });
  });
});

describe("S3ObjectStorage", () => {
  const previousBucket = process.env.S3_BUCKET;
  const previousRegion = process.env.S3_REGION;
  const previousAccessKey = process.env.S3_ACCESS_KEY_ID;
  const previousSecret = process.env.S3_SECRET_ACCESS_KEY;
  const previousEndpoint = process.env.S3_ENDPOINT;
  const previousPublicBase = process.env.S3_PUBLIC_BASE_URL;

  afterEach(() => {
    if (previousBucket === undefined) delete process.env.S3_BUCKET;
    else process.env.S3_BUCKET = previousBucket;
    if (previousRegion === undefined) delete process.env.S3_REGION;
    else process.env.S3_REGION = previousRegion;
    if (previousAccessKey === undefined) delete process.env.S3_ACCESS_KEY_ID;
    else process.env.S3_ACCESS_KEY_ID = previousAccessKey;
    if (previousSecret === undefined) delete process.env.S3_SECRET_ACCESS_KEY;
    else process.env.S3_SECRET_ACCESS_KEY = previousSecret;
    if (previousEndpoint === undefined) delete process.env.S3_ENDPOINT;
    else process.env.S3_ENDPOINT = previousEndpoint;
    if (previousPublicBase === undefined) delete process.env.S3_PUBLIC_BASE_URL;
    else process.env.S3_PUBLIC_BASE_URL = previousPublicBase;
  });

  it("reports an actionable configuration error when no bucket is configured", async () => {
    delete process.env.S3_BUCKET;
    const storage = new S3ObjectStorage();
    expect(storage.providerName()).toBe("s3");
    expect(storage.isReady()).toBe(false);
    await expect(storage.presignUpload({ equipmentId: "equipment_sony_a7iv", contentType: "image/jpeg" })).rejects.toMatchObject({ response: expect.objectContaining({ code: "STORAGE_NOT_CONFIGURED" }) });
  });

  it("creates a signed PUT URL without sending bytes through the API", async () => {
    process.env.S3_BUCKET = "camera-rental-images";
    process.env.S3_REGION = "ap-southeast-1";
    process.env.S3_ACCESS_KEY_ID = "test-access-key";
    process.env.S3_SECRET_ACCESS_KEY = "test-secret-key";
    process.env.S3_ENDPOINT = "https://s3.test.example";
    process.env.S3_PUBLIC_BASE_URL = "https://cdn.test.example/camera-rental";
    const storage = new S3ObjectStorage();
    const result = await storage.presignUpload({ equipmentId: "equipment_sony_a7iv", contentType: "image/webp" });
    expect(result.uploadUrl).toContain("s3.test.example");
    expect(result.uploadUrl).toContain("X-Amz-Signature");
    expect(result.storageKey).toMatch(/^equipment\/equipment_sony_a7iv\/.+\.webp$/);
    expect(storage.publicUrl(result.storageKey)).toBe(`https://cdn.test.example/camera-rental/${result.storageKey}`);
  });
});
