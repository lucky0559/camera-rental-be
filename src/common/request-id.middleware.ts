import { Injectable, NestMiddleware } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { NextFunction, Request, Response } from "express";

type RequestWithId = Request & { requestId?: string };

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(request: RequestWithId, response: Response, next: NextFunction): void {
    const candidate = request.header("x-request-id");
    const requestId = candidate && /^[A-Za-z0-9_-]{8,80}$/.test(candidate)
      ? candidate
      : `req_${randomUUID().replaceAll("-", "")}`;

    request.requestId = requestId;
    response.setHeader("x-request-id", requestId);
    next();
  }
}

