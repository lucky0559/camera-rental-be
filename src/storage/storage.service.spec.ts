import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CloudinaryObjectStorage, LocalObjectStorage, S3ObjectStorage } from "./storage.service";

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

describe("CloudinaryObjectStorage", () => {
  const previousCloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const previousApiKey = process.env.CLOUDINARY_API_KEY;
  const previousApiSecret = process.env.CLOUDINARY_API_SECRET;
  const previousPublicBase = process.env.CLOUDINARY_PUBLIC_BASE_URL;
  const previousExpiry = process.env.STORAGE_UPLOAD_EXPIRY_SECONDS;
  const previousFetch = global.fetch;

  beforeEach(() => {
    process.env.CLOUDINARY_CLOUD_NAME = "camera-rental";
    process.env.CLOUDINARY_API_KEY = "cloudinary-api-key";
    process.env.CLOUDINARY_API_SECRET = "cloudinary-api-secret";
    process.env.CLOUDINARY_PUBLIC_BASE_URL = "https://res.cloudinary.com/camera-rental/image/upload/f_auto,q_auto";
    process.env.STORAGE_UPLOAD_EXPIRY_SECONDS = "900";
    global.fetch = jest.fn() as unknown as typeof fetch;
  });

  afterEach(() => {
    if (previousCloudName === undefined) delete process.env.CLOUDINARY_CLOUD_NAME; else process.env.CLOUDINARY_CLOUD_NAME = previousCloudName;
    if (previousApiKey === undefined) delete process.env.CLOUDINARY_API_KEY; else process.env.CLOUDINARY_API_KEY = previousApiKey;
    if (previousApiSecret === undefined) delete process.env.CLOUDINARY_API_SECRET; else process.env.CLOUDINARY_API_SECRET = previousApiSecret;
    if (previousPublicBase === undefined) delete process.env.CLOUDINARY_PUBLIC_BASE_URL; else process.env.CLOUDINARY_PUBLIC_BASE_URL = previousPublicBase;
    if (previousExpiry === undefined) delete process.env.STORAGE_UPLOAD_EXPIRY_SECONDS; else process.env.STORAGE_UPLOAD_EXPIRY_SECONDS = previousExpiry;
    global.fetch = previousFetch;
  });

  it("creates signed browser POST fields and a Cloudinary delivery URL", async () => {
    const storage = new CloudinaryObjectStorage();
    const result = await storage.presignUpload({ equipmentId: "equipment_sony_a7iv", contentType: "image/jpeg" });

    expect(storage.providerName()).toBe("cloudinary");
    expect(storage.isReady()).toBe(true);
    expect(result.uploadMethod).toBe("POST");
    expect(result.uploadUrl).toBe("https://api.cloudinary.com/v1_1/camera-rental/image/upload");
    expect(result.storageKey).toMatch(/^equipment\/equipment_sony_a7iv\/[0-9a-f-]+$/);
    expect(result.uploadFields).toMatchObject({
      api_key: "cloudinary-api-key",
      public_id: result.storageKey,
      timestamp: expect.any(String),
      signature: expect.stringMatching(/^[0-9a-f]{40}$/)
    });
    expect(storage.publicUrl(result.storageKey)).toBe(`https://res.cloudinary.com/camera-rental/image/upload/f_auto,q_auto/${result.storageKey}`);
  });

  it("destroys an image with a signed, CDN-invalidating request", async () => {
    const fetchMock = global.fetch as jest.MockedFunction<typeof fetch>;
    fetchMock.mockResolvedValue({ ok: true, status: 200 } as Response);
    const storage = new CloudinaryObjectStorage();
    const storageKey = "equipment/equipment_sony_a7iv/123e4567-e89b-12d3-a456-426614174000";

    await expect(storage.remove(storageKey)).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.cloudinary.com/v1_1/camera-rental/image/destroy");
    expect(request?.method).toBe("POST");
    expect(request?.headers).toEqual({ "content-type": "application/x-www-form-urlencoded" });
    const body = request?.body as URLSearchParams;
    expect(body.get("public_id")).toBe(storageKey);
    expect(body.get("invalidate")).toBe("true");
    expect(body.get("api_key")).toBe("cloudinary-api-key");
    expect(body.get("signature")).toMatch(/^[0-9a-f]{40}$/);
  });

  it("reports missing credentials without calling Cloudinary", async () => {
    delete process.env.CLOUDINARY_API_SECRET;
    const storage = new CloudinaryObjectStorage();
    expect(storage.isReady()).toBe(false);
    await expect(storage.presignUpload({ equipmentId: "equipment_sony_a7iv", contentType: "image/jpeg" })).rejects.toMatchObject({ response: expect.objectContaining({ code: "STORAGE_NOT_CONFIGURED" }) });
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
