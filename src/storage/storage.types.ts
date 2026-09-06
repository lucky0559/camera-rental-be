export interface PresignedUpload {
  uploadId: string;
  storageKey: string;
  uploadUrl: string;
  expiresInSeconds: number;
  contentType: string;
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
  providerName(): "local" | "s3";
}

export const OBJECT_STORAGE = "OBJECT_STORAGE";
