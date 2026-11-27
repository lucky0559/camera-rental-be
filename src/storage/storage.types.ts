export interface PresignedUpload {
  uploadId: string;
  storageKey: string;
  uploadUrl: string;
  expiresInSeconds: number;
  contentType: string;
  /** Direct-upload method; legacy providers default to PUT. */
  uploadMethod?: "PUT" | "POST";
  /** Form fields required by a direct POST upload provider. */
  uploadFields?: Record<string, string>;
}

export interface CompleteUploadInput {
  equipmentId: string;
  uploadId: string;
  contentType: string;
  body: Buffer;
}

export interface StoredObject {
  body: Buffer;
  contentType: string;
}

export interface ObjectStorage {
  presignUpload(input: { equipmentId: string; contentType: string }): Promise<PresignedUpload>;
  completeUpload(input: CompleteUploadInput): Promise<{ storageKey: string }>;
  remove(storageKey: string): Promise<void>;
  publicUrl(storageKey: string): string;
  read(storageKey: string): Promise<StoredObject>;
  isReady(): boolean;
  providerName(): "local" | "s3" | "cloudinary";
}

export const OBJECT_STORAGE = "OBJECT_STORAGE";
