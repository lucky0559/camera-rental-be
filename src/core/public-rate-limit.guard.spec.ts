import { ExecutionContext } from "@nestjs/common";
import { InMemoryStore } from "./in-memory.store";
import { PublicRateLimitGuard } from "./public-rate-limit.guard";

function context() {
  const headers: Record<string, string> = {};
  const request = { method: "POST", path: "/api/v1/inquiries", ip: "127.0.0.1", socket: { remoteAddress: "127.0.0.1" }, route: { path: "/inquiries" } };
  const response = { setHeader(name: string, value: string) { headers[name] = value; } };
  return { execution: { switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }) } as unknown as ExecutionContext, headers };
}

describe("PublicRateLimitGuard", () => {
  it("allows ten requests and returns a retry hint on the next one", () => {
    const guard = new PublicRateLimitGuard(new InMemoryStore());
    for (let attempt = 0; attempt < 10; attempt += 1) expect(guard.canActivate(context().execution)).toBe(true);
    const next = context();
    expect(() => guard.canActivate(next.execution)).toThrow();
    expect(Number(next.headers["Retry-After"])).toBeGreaterThan(0);
  });
});
