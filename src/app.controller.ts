import { Controller, Get } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";

@ApiTags("meta")
@Controller()
export class AppController {
  @Get()
  @ApiOperation({ summary: "Read API metadata" })
  getMetadata(): { service: string; version: string } {
    return { service: "camera-rental-be", version: "0.1.0" };
  }
}

