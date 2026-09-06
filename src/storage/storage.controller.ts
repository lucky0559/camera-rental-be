import { Controller, Get, Inject, Param, Put, Req, Res, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Request, Response } from "express";
import { AdminAuthGuard } from "../auth/auth.guard";
import { OBJECT_STORAGE } from "./storage.types";
import type { ObjectStorage } from "./storage.types";

@ApiTags("media")
@Controller()
export class StorageController {
  constructor(@Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage) {}

  @Put("admin/equipment/:id/images/upload/:uploadId")
  @UseGuards(AdminAuthGuard)
  @ApiOperation({ summary: "Complete a local development image upload" })
  async completeLocalUpload(@Param("id") equipmentId: string, @Param("uploadId") uploadId: string, @Req() request: Request) {
    const contentType = (request.header("content-type") ?? "").split(";", 1)[0].trim();
    const body = Buffer.isBuffer(request.body) ? request.body : await readBody(request);
    const result = await this.storage.completeUpload({ equipmentId, uploadId, contentType, body });
    return { data: result };
  }

  @Get("media/:key")
  @ApiOperation({ summary: "Serve a locally stored equipment image" })
  async media(@Param("key") key: string, @Res() response: Response): Promise<void> {
    const result = await this.storage.read(decodeURIComponent(key));
    response.type(result.contentType).send(result.body);
  }
}

async function readBody(request: Request): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}
