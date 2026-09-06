import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { join, normalize, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import type { CompleteUploadInput, ObjectStorage, PresignedUpload, StoredObject } from "./storage.types";

const SUPPORTED_CONTENT_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const CONTENT_TYPE_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp"
};

function assertContentType(contentType: string): void {
  if (!SUPPORTED_CONTENT_TYPES.has(contentType)) {
    throw new ConflictException({ code: "IMAGE_TYPE_UNSUPPORTED", message: "Only JPEG, PNG, and WebP images are supported." });
  }
}

function assertImageSignature(body: Buffer, contentType: string): void {
  const valid = contentType === "image/jpeg"
    ? body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff
    : contentType === "image/png"
      ? body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      : body.length >= 12 && body.subarray(0, 4).toString("ascii") === "RIFF" && body.subarray(8, 12).toString("ascii") === "WEBP";
  if (!valid) throw new ConflictException({ code: "UPLOAD_CONTENT_INVALID", message: "The image bytes do not match the declared content type." });
}

function uploadExpirySeconds(): number {
  const configured = Number(process.env.STORAGE_UPLOAD_EXPIRY_SECONDS ?? 900);
  return Number.isFinite(configured) ? Math.min(3600, Math.max(60, Math.floor(configured))) : 900;
}

function maxUploadBytes(): number {
  const configured = Number(process.env.STORAGE_MAX_UPLOAD_BYTES ?? 10 * 1024 * 1024);
  return Number.isFinite(configured) ? Math.min(25 * 1024 * 1024, Math.max(1, Math.floor(configured))) : 10 * 1024 * 1024;
}

function apiPublicOrigin(): string {
  const configured = process.env.API_PUBLIC_ORIGIN?.trim();
  if (configured) return configured.replace(/\/$/, "");
  return `http://localhost:${process.env.PORT ?? "4000"}/api/v1`;
}

@Injectable()
export class LocalObjectStorage implements ObjectStorage {
  private readonly pending = new Map<string, { equipmentId: string; storageKey: string; contentType: string; expiresAt: number }>();
  private readonly rootDir = resolve(process.env.STORAGE_LOCAL_DIR ?? join(process.cwd(), ".data", "media"));

  async presignUpload(input: { equipmentId: string; contentType: string }): Promise<PresignedUpload> {
    assertContentType(input.contentType);
    const uploadId = randomUUID();
    const storageKey = `equipment/${safeSegment(input.equipmentId)}/${uploadId}.${CONTENT_TYPE_EXTENSIONS[input.contentType]}`;
    const expiresInSeconds = uploadExpirySeconds();
    this.pending.set(uploadId, {
      equipmentId: input.equipmentId,
      storageKey,
      contentType: input.contentType,
      expiresAt: Date.now() + expiresInSeconds * 1000
    });
    return {
      uploadId,
      storageKey,
      uploadUrl: `${apiPublicOrigin()}/admin/equipment/${encodeURIComponent(input.equipmentId)}/images/upload/${uploadId}`,
      expiresInSeconds,
      contentType: input.contentType
    };
  }

  async completeUpload(input: CompleteUploadInput): Promise<{ storageKey: string }> {
    const pending = this.pending.get(input.uploadId);
    if (!pending || pending.equipmentId !== input.equipmentId) {
      throw new NotFoundException({ code: "UPLOAD_NOT_FOUND", message: "The image upload session was not found or has expired." });
    }
    this.pending.delete(input.uploadId);
    if (pending.expiresAt <= Date.now()) {
      throw new ConflictException({ code: "UPLOAD_EXPIRED", message: "The image upload URL has expired." });
    }
    assertContentType(input.contentType);
    if (pending.contentType !== input.contentType) {
      throw new ConflictException({ code: "UPLOAD_CONTENT_TYPE_MISMATCH", message: "The upload content type does not match the presigned request." });
    }
    if (input.body.length === 0 || input.body.length > maxUploadBytes()) {
      throw new ConflictException({ code: "UPLOAD_SIZE_INVALID", message: `Image uploads must be between 1 byte and ${maxUploadBytes()} bytes.` });
    }
    assertImageSignature(input.body, input.contentType);
    const destination = this.filePath(pending.storageKey);
    await mkdir(resolve(destination, ".."), { recursive: true });
    await writeFile(destination, input.body, { flag: "wx" });
    return { storageKey: pending.storageKey };
  }

  publicUrl(storageKey: string): string {
    return `${apiPublicOrigin()}/media/${encodeURIComponent(storageKey)}`;
  }

  async read(storageKey: string): Promise<StoredObject> {
    const safePath = this.filePath(storageKey);
    try {
      const [body] = await Promise.all([readFile(safePath), stat(safePath)]);
      return { body, contentType: CONTENT_TYPE_BY_EXTENSION[extensionFor(storageKey)] ?? "application/octet-stream" };
    } catch {
      throw new NotFoundException({ code: "MEDIA_NOT_FOUND", message: "The image was not found." });
    }
  }

  async remove(storageKey: string): Promise<void> {
    const safePath = this.filePath(storageKey);
    try {
      await unlink(safePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  isReady(): boolean {
    return true;
  }

  providerName(): "local" {
    return "local";
  }

  private filePath(storageKey: string): string {
    const normalized = normalize(storageKey);
    const candidate = resolve(this.rootDir, normalized);
    const rootRelative = relative(this.rootDir, candidate);
    if (!rootRelative || rootRelative.startsWith("..") || rootRelative.includes(`..${sep}`)) {
      throw new ConflictException({ code: "STORAGE_KEY_INVALID", message: "The storage key is invalid." });
    }
    return candidate;
  }
}

@Injectable()
export class S3ObjectStorage implements ObjectStorage {
  private readonly bucket = process.env.S3_BUCKET?.trim();
  private readonly region = process.env.S3_REGION?.trim() || "ap-southeast-1";
  private readonly endpoint = process.env.S3_ENDPOINT?.trim() || undefined;
  private readonly publicBaseUrl = process.env.S3_PUBLIC_BASE_URL?.trim().replace(/\/$/, "") || undefined;
  private readonly expiresInSeconds = uploadExpirySeconds();
  private readonly client: S3Client;

  constructor() {
    const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim();
    const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim();
    this.client = new S3Client({
      region: this.region,
      endpoint: this.endpoint,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
      ...(accessKeyId && secretAccessKey ? { credentials: { accessKeyId, secretAccessKey } } : {})
    });
  }

  async presignUpload(input: { equipmentId: string; contentType: string }): Promise<PresignedUpload> {
    this.assertConfigured();
    assertContentType(input.contentType);
    const uploadId = randomUUID();
    const storageKey = `equipment/${safeSegment(input.equipmentId)}/${uploadId}.${CONTENT_TYPE_EXTENSIONS[input.contentType]}`;
    const uploadUrl = await getSignedUrl(this.client, new PutObjectCommand({ Bucket: this.bucket, Key: storageKey, ContentType: input.contentType }), { expiresIn: this.expiresInSeconds });
    return { uploadId, storageKey, uploadUrl, expiresInSeconds: this.expiresInSeconds, contentType: input.contentType };
  }

  async completeUpload(_input: CompleteUploadInput): Promise<{ storageKey: string }> {
    throw new ConflictException({ code: "DIRECT_UPLOAD_REQUIRED", message: "Upload directly to the storage URL returned by presign." });
  }

  async remove(storageKey: string): Promise<void> {
    this.assertConfigured();
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: storageKey }));
  }

  publicUrl(storageKey: string): string {
    if (this.publicBaseUrl) return `${this.publicBaseUrl}/${storageKey.split("/").map(encodeURIComponent).join("/")}`;
    if (this.endpoint) return `${this.endpoint.replace(/\/$/, "")}/${this.bucket}/${storageKey.split("/").map(encodeURIComponent).join("/")}`;
    return `https://${this.bucket}.s3.${this.region}.amazonaws.com/${storageKey.split("/").map(encodeURIComponent).join("/")}`;
  }

  async read(storageKey: string): Promise<StoredObject> {
    this.assertConfigured();
    const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: storageKey }));
    if (!result.Body) throw new NotFoundException({ code: "MEDIA_NOT_FOUND", message: "The image was not found." });
    const body = await bodyToBuffer(result.Body);
    return { body, contentType: result.ContentType ?? CONTENT_TYPE_BY_EXTENSION[extensionFor(storageKey)] ?? "application/octet-stream" };
  }

  isReady(): boolean {
    return Boolean(this.bucket && this.region);
  }

  providerName(): "s3" {
    return "s3";
  }

  private assertConfigured(): void {
    if (!this.bucket) {
      throw new ServiceUnavailableException({ code: "STORAGE_NOT_CONFIGURED", message: "S3_BUCKET must be configured when STORAGE_PROVIDER=s3." });
    }
  }
}

const CONTENT_TYPE_BY_EXTENSION: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp"
};

function safeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120) || "equipment";
}

function extensionFor(storageKey: string): string {
  return storageKey.split(".").pop()?.toLowerCase() ?? "";
}

async function bodyToBuffer(body: unknown): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const stream = body as {
    transformToByteArray?: () => Promise<Uint8Array>;
    [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array>;
    getReader?: () => ReadableStreamDefaultReader<Uint8Array>;
  };
  if (stream.transformToByteArray) return Buffer.from(await stream.transformToByteArray());
  if (stream[Symbol.asyncIterator]) {
    for await (const chunk of stream as AsyncIterable<Uint8Array>) chunks.push(Buffer.from(chunk));
  } else {
    if (!stream.getReader) throw new Error("Unsupported object storage response body.");
    const reader = stream.getReader();
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      chunks.push(Buffer.from(next.value));
    }
  }
  return Buffer.concat(chunks);
}
