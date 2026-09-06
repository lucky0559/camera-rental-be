import { Controller, Get, Header, HttpStatus, Optional, Res } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { Response } from "express";
import { HealthService } from "./health.service";
import { MetricsService } from "../core/metrics.service";

@ApiTags("health")
@Controller("health")
export class HealthController {
  constructor(private readonly healthService: HealthService, @Optional() private readonly metrics?: MetricsService) {}

  @Get()
  @ApiOperation({ summary: "Check whether the API process is alive" })
  @ApiResponse({ status: 200, description: "The API process is alive." })
  getLiveness() {
    return this.healthService.getLiveness();
  }

  @Get("ready")
  @ApiOperation({ summary: "Check whether required dependencies are configured" })
  @ApiResponse({ status: 200, description: "The API is ready." })
  @ApiResponse({ status: 503, description: "A required dependency is not ready." })
  getReadiness(@Res({ passthrough: true }) response: Response) {
    const readiness = this.healthService.getReadiness();
    if (readiness.status === "not_ready") {
      response.status(HttpStatus.SERVICE_UNAVAILABLE);
    }
    return readiness;
  }

  @Get("metrics")
  @Header("content-type", "text/plain; version=0.0.4; charset=utf-8")
  @ApiOperation({ summary: "Expose process metrics for internal monitoring" })
  @ApiResponse({ status: 200, description: "Prometheus-compatible process metrics." })
  metricsText(): string {
    return this.metrics?.toPrometheus() ?? "";
  }
}
