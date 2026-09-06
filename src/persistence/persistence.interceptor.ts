import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from "@nestjs/common";
import { Request } from "express";
import { concatMap, from, map, Observable } from "rxjs";
import { PersistenceService } from "./persistence.service";

@Injectable()
export class PersistenceInterceptor implements NestInterceptor {
  constructor(private readonly persistence: PersistenceService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request>();
    if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return next.handle();
    return next.handle().pipe(concatMap((result) => from(this.persistence.flush()).pipe(map(() => result))));
  }
}
