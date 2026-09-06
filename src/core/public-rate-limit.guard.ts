import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { Request, Response } from "express";
import { InMemoryStore } from "./in-memory.store";

const WINDOW_MS = 15 * 60 * 1000;
const MAX_REQUESTS = 10;

@Injectable()
export class PublicRateLimitGuard implements CanActivate {
  constructor(private readonly store: InMemoryStore) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const ip = request.ip ?? request.socket.remoteAddress ?? "unknown";
    const route = request.route?.path ?? request.path;
    const key = `${request.method}:${route}:${ip}`;
    const now = Date.now();
    const current = this.store.rateLimits.get(key);
    if (!current || current.resetAt <= now) {
      this.store.rateLimits.set(key, { count: 1, resetAt: now + WINDOW_MS });
      return true;
    }
    if (current.count >= MAX_REQUESTS) {
      const response = context.switchToHttp().getResponse<Response>();
      response.setHeader("Retry-After", String(Math.ceil((current.resetAt - now) / 1000)));
      throw new HttpException({ code: "RATE_LIMITED", message: "Too many requests. Please try again later." }, HttpStatus.TOO_MANY_REQUESTS);
    }
    current.count += 1;
    return true;
  }
}
