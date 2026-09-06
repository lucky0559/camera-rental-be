import { readFile } from "node:fs/promises";

const document = await readFile(new URL("../openapi/openapi.yaml", import.meta.url), "utf8");
const requiredFragments = [
  "openapi: 3.0.3",
  ...[
    "/health",
    "/health/ready",
    "/health/metrics",
    "/equipment",
    "/equipment/{slug}",
    "/estimates",
    "/availability/check",
    "/booking-requests",
    "/booking-status/{token}",
    "/inquiries",
    "/public-settings",
    "/auth/login",
    "/auth/refresh",
    "/auth/logout",
    "/auth/me",
    "/admin",
    "/admin/users",
    "/admin/users/{id}",
    "/admin/equipment",
    "/admin/equipment/{id}",
    "/admin/equipment/{id}/blocks",
    "/admin/availability-blocks/{id}",
    "/admin/booking-requests",
    "/admin/booking-requests/{id}",
    "/admin/booking-requests/{id}/approve",
    "/admin/booking-requests/{id}/reject",
    "/admin/booking-requests/{id}/cancel",
    "/admin/booking-requests/{id}/estimate",
    "/admin/rentals",
    "/admin/rentals/{id}",
    "/admin/rentals/{id}/pickup",
    "/admin/rentals/{id}/return",
    "/admin/rentals/{id}/cancel",
    "/admin/calendar",
    "/admin/inquiries",
    "/admin/inquiries/{id}",
    "/admin/email-deliveries",
    "/admin/email-deliveries/{id}/retry",
    "/admin/settings"
  ].map((path) => `  ${path}:`)
];
const missing = requiredFragments.filter((fragment) => !document.includes(fragment));

if (missing.length > 0) {
  console.error(`OpenAPI contract is missing: ${missing.join(", ")}`);
  process.exit(1);
}

console.log("OpenAPI contract contains all implemented public and admin routes.");
