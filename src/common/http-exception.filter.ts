import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger
} from "@nestjs/common";
import { Request, Response } from "express";

type RequestWithId = Request & { requestId?: string };
type ExceptionPayload = { code?: string; message?: string | string[]; fields?: Record<string, unknown> };

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const response = context.getResponse<Response>();
    const request = context.getRequest<RequestWithId>();
    const isHttpException = exception instanceof HttpException;
    const status = isHttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const raw = isHttpException ? exception.getResponse() : undefined;
    const payload = typeof raw === "object" && raw !== null ? raw as ExceptionPayload : undefined;
    const message = Array.isArray(payload?.message) ? payload.message.join("; ") : payload?.message ?? (typeof raw === "string" ? raw : "Unexpected server error");
    const fields = payload?.fields;
    const code = payload?.code ?? (status >= 500 ? "INTERNAL_ERROR" : "HTTP_ERROR");

    if (!isHttpException) {
      const error = exception instanceof Error ? exception : new Error(String(exception));
      this.logger.error(JSON.stringify({ event: "http.error", requestId: request.requestId ?? "unknown", method: request.method, path: request.originalUrl.split("?", 1)[0], errorName: error.name, message: error.message.slice(0, 500) }));
    }

    response.status(status).json({
      error: {
        code,
        message,
        ...(fields ? { fields } : {}),
        requestId: request.requestId ?? "unknown"
      }
    });
  }
}
