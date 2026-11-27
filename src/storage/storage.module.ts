import { Global, Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { StorageController } from "./storage.controller";
import { CloudinaryObjectStorage, LocalObjectStorage, S3ObjectStorage } from "./storage.service";
import { OBJECT_STORAGE, ObjectStorage } from "./storage.types";

@Global()
@Module({
  imports: [AuthModule],
  controllers: [StorageController],
  providers: [
    LocalObjectStorage,
    S3ObjectStorage,
    CloudinaryObjectStorage,
    {
      provide: OBJECT_STORAGE,
      useFactory: (local: LocalObjectStorage, s3: S3ObjectStorage, cloudinary: CloudinaryObjectStorage): ObjectStorage => {
        const provider = (process.env.STORAGE_PROVIDER ?? "local").trim().toLowerCase();
        if (provider === "local") return local;
        if (provider === "s3") return s3;
        if (provider === "cloudinary") return cloudinary;
        throw new Error(`Unsupported STORAGE_PROVIDER: ${provider}`);
      },
      inject: [LocalObjectStorage, S3ObjectStorage, CloudinaryObjectStorage]
    }
  ],
  exports: [OBJECT_STORAGE]
})
export class StorageModule {}
