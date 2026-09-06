import { MetricsService } from "./metrics.service";

describe("MetricsService", () => {
  it("aggregates labelled counters and emits Prometheus text", () => {
    const metrics = new MetricsService();
    metrics.recordHttp("GET", "/health", 200, 4);
    metrics.recordHttp("GET", "/health", 200, 6);
    metrics.increment("camera_rental_email_sent_total", { template: "booking_requested" });

    const output = metrics.toPrometheus();

    expect(output).toContain('camera_rental_http_requests_total{method="GET",path="/health",status="200"} 2');
    expect(output).toContain('camera_rental_http_request_duration_ms_sum{method="GET",path="/health"} 10');
    expect(output).toContain('camera_rental_email_sent_total{template="booking_requested"} 1');
  });
});
