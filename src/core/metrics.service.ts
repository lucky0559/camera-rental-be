import { Injectable } from "@nestjs/common";

type Labels = Record<string, string | number>;

type Counter = {
  name: string;
  labels: Labels;
  value: number;
};

@Injectable()
export class MetricsService {
  private readonly counters = new Map<string, Counter>();

  increment(name: string, labels: Labels = {}, amount = 1): void {
    const sortedLabels = this.sortedLabels(labels);
    const key = `${name}:${JSON.stringify(sortedLabels)}`;
    const existing = this.counters.get(key);
    if (existing) {
      existing.value += amount;
      return;
    }
    this.counters.set(key, { name, labels: sortedLabels, value: amount });
  }

  recordHttp(method: string, path: string, statusCode: number, durationMs: number): void {
    const labels = { method, path };
    this.increment("camera_rental_http_requests_total", { ...labels, status: statusCode });
    this.increment("camera_rental_http_request_duration_ms_sum", labels, Math.max(0, durationMs));
    this.increment("camera_rental_http_request_duration_ms_count", labels);
  }

  toPrometheus(): string {
    const lines = [
      "# HELP camera_rental_http_requests_total Completed HTTP requests.",
      "# TYPE camera_rental_http_requests_total counter",
      "# HELP camera_rental_http_request_duration_ms_sum Sum of completed HTTP request durations in milliseconds.",
      "# TYPE camera_rental_http_request_duration_ms_sum counter",
      "# HELP camera_rental_http_request_duration_ms_count Number of completed HTTP requests observed for duration.",
      "# TYPE camera_rental_http_request_duration_ms_count counter"
    ];
    for (const counter of [...this.counters.values()].sort((a, b) => a.name.localeCompare(b.name) || JSON.stringify(a.labels).localeCompare(JSON.stringify(b.labels)))) {
      lines.push(`${counter.name}${this.formatLabels(counter.labels)} ${counter.value}`);
    }
    return `${lines.join("\n")}\n`;
  }

  private sortedLabels(labels: Labels): Labels {
    return Object.fromEntries(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)));
  }

  private formatLabels(labels: Labels): string {
    const entries = Object.entries(labels);
    if (!entries.length) return "";
    return `{${entries.map(([key, value]) => `${key}="${this.escape(String(value))}"`).join(",")}}`;
  }

  private escape(value: string): string {
    return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n");
  }
}
