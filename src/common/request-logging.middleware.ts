import { Injectable, Logger, NestMiddleware } from "@nestjs/common";
import { NextFunction, Request, Response } from "express";
import { MetricsService } from "../core/metrics.service";

type RequestWithId = Request & { requestId?: string };

@Injectable()
export class RequestLoggingMiddleware implements NestMiddleware {
  private readonly logger = new Logger("http");

  constructor(private readonly metrics: MetricsService = new MetricsService()) {}

  use(request: RequestWithId, response: Response, next: NextFunction): void {
    const startedAt = Date.now();
    response.once("finish", () => {
      if (process.env.REQUEST_LOGGING === "false") return;
      const rawPath = request.route?.path ? `${request.baseUrl}${request.route.path}` : request.originalUrl.split("?", 1)[0];
      const path = this.safePath(rawPath);
      const durationMs = Date.now() - startedAt;
      this.metrics.recordHttp(request.method, path, response.statusCode, durationMs);
      this.logger.log(JSON.stringify({
        event: "http.request",
        requestId: request.requestId ?? "unknown",
        method: request.method,
        path,
        statusCode: response.statusCode,
        durationMs
      }));
    });
    next();
  }

  private safePath(path: string): string {
    return path
      .replace(/(\/booking-status\/)[^/]+/g, "$1:token")
      .replace(/(\/media\/)[^/]+/g, "$1:key")
      .replace(/\/[A-Za-z0-9_-]{24,}/g, "/:id");
  }
}
