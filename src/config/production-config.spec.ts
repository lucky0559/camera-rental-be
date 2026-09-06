import { assertProductionConfiguration, productionConfigurationErrors } from "./production-config";

const validEnvironment = {
  NODE_ENV: "production",
  PERSISTENCE_MODE: "prisma",
  DATABASE_URL: "postgresql://db.example/camera_rental",
  FRONTEND_ORIGIN: "https://rentals.example.com",
  ADMIN_PASSWORD_HASH: "scrypt$32768$8$1$salt$hash",
  EMAIL_PROVIDER: "resend",
  EMAIL_FROM: "Camera Rental <bookings@rentals.example.com>",
  RESEND_API_KEY: "re_test_key",
  STORAGE_PROVIDER: "s3",
  S3_BUCKET: "camera-rental-prod",
  S3_REGION: "ap-southeast-1",
  S3_PUBLIC_BASE_URL: "https://cdn.rentals.example.com"
};

describe("production configuration", () => {
  it("accepts a complete HTTPS Prisma/Resend/S3 configuration", () => {
    expect(productionConfigurationErrors(validEnvironment)).toEqual([]);
    expect(() => assertProductionConfiguration(validEnvironment)).not.toThrow();
  });

  it("accepts a complete HTTPS Prisma/Brevo/R2 configuration", () => {
    expect(productionConfigurationErrors({
      ...validEnvironment,
      EMAIL_PROVIDER: "brevo",
      BREVO_API_KEY: "xkeysib-test-key",
      S3_ENDPOINT: "https://account-id.r2.cloudflarestorage.com",
      S3_REGION: "auto",
      RESEND_API_KEY: undefined
    })).toEqual([]);
  });

  it("rejects insecure or development-only fallbacks", () => {
    const errors = productionConfigurationErrors({
      PERSISTENCE_MODE: "memory",
      FRONTEND_ORIGIN: "http://localhost:3000",
      ADMIN_PASSWORD_HASH: "sha256",
      EMAIL_PROVIDER: "log",
      STORAGE_PROVIDER: "local"
    });
    expect(errors).toEqual(expect.arrayContaining([
      "PERSISTENCE_MODE must be prisma",
      "FRONTEND_ORIGIN must be a deployed HTTPS origin",
      "ADMIN_PASSWORD_HASH must be an scrypt verifier",
      "EMAIL_PROVIDER must be resend or brevo",
      "STORAGE_PROVIDER must be s3"
    ]));
    expect(() => assertProductionConfiguration({})).toThrow("Production configuration invalid");
  });
});
