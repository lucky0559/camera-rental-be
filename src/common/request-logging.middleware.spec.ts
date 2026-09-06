import { EventEmitter } from "node:events";
import { Logger } from "@nestjs/common";
import { RequestLoggingMiddleware } from "./request-logging.middleware";

describe("RequestLoggingMiddleware", () => {
  const original = process.env.REQUEST_LOGGING;

  afterEach(() => {
    if (original === undefined) delete process.env.REQUEST_LOGGING;
    else process.env.REQUEST_LOGGING = original;
    jest.restoreAllMocks();
  });

  it("logs a structured, query-free request completion event", () => {
    const logger = jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    const response = new EventEmitter() as EventEmitter & { statusCode: number; once: EventEmitter["once"] };
    response.statusCode = 201;
    const next = jest.fn();
    const middleware = new RequestLoggingMiddleware();

    middleware.use({ method: "POST", originalUrl: "/api/v1/booking-requests?email=secret", requestId: "req_test" } as never, response as never, next);
    response.emit("finish");

    expect(next).toHaveBeenCalledTimes(1);
    expect(logger).toHaveBeenCalledWith(expect.stringContaining('"event":"http.request"'));
    expect(logger).toHaveBeenCalledWith(expect.not.stringContaining("secret"));
    expect(logger).toHaveBeenCalledWith(expect.stringContaining('"path":"/api/v1/booking-requests"'));
  });

  it("can be disabled for local noise reduction", () => {
    process.env.REQUEST_LOGGING = "false";
    const logger = jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    const response = new EventEmitter() as EventEmitter & { statusCode: number; once: EventEmitter["once"] };
    response.statusCode = 200;

    new RequestLoggingMiddleware().use({ method: "GET", originalUrl: "/health" } as never, response as never, jest.fn());
    response.emit("finish");

    expect(logger).not.toHaveBeenCalled();
  });
});
