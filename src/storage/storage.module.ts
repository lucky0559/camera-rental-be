import { Global, Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { StorageController } from "./storage.controller";
import { LocalObjectStorage, S3ObjectStorage } from "./storage.service";
import { OBJECT_STORAGE, ObjectStorage } from "./storage.types";

@Global()
@Module({
  imports: [AuthModule],
  controllers: [StorageController],
  providers: [
    LocalObjectStorage,
    S3ObjectStorage,
    {
      provide: OBJECT_STORAGE,
      useFactory: (local: LocalObjectStorage, s3: S3ObjectStorage): ObjectStorage => {
        const provider = (process.env.STORAGE_PROVIDER ?? "local").trim().toLowerCase();
        if (provider === "local") return local;
        if (provider === "s3") return s3;
        throw new Error(`Unsupported STORAGE_PROVIDER: ${provider}`);
      },
      inject: [LocalObjectStorage, S3ObjectStorage]
    }
  ],
  exports: [OBJECT_STORAGE]
})
export class StorageModule {}
