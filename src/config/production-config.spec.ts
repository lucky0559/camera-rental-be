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
  STORAGE_PROVIDER: "cloudinary",
  CLOUDINARY_CLOUD_NAME: "camera-rental",
  CLOUDINARY_API_KEY: "cloudinary-api-key",
  CLOUDINARY_API_SECRET: "cloudinary-api-secret",
  CLOUDINARY_PUBLIC_BASE_URL: "https://res.cloudinary.com/camera-rental/image/upload/f_auto,q_auto"
};

describe("production configuration", () => {
  it("accepts a complete HTTPS Prisma/Resend/Cloudinary configuration", () => {
    expect(productionConfigurationErrors(validEnvironment)).toEqual([]);
    expect(() => assertProductionConfiguration(validEnvironment)).not.toThrow();
  });

  it("accepts a complete HTTPS Prisma/Brevo/Cloudinary configuration", () => {
    expect(productionConfigurationErrors({
      ...validEnvironment,
      EMAIL_PROVIDER: "brevo",
      BREVO_API_KEY: "xkeysib-test-key",
      RESEND_API_KEY: undefined,
      CLOUDINARY_PUBLIC_BASE_URL: "https://res.cloudinary.com/camera-rental/image/upload/f_auto,q_auto"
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
       "STORAGE_PROVIDER must be cloudinary"
    ]));
    expect(() => assertProductionConfiguration({})).toThrow("Production configuration invalid");
  });

  it("rejects an insecure Cloudinary delivery override", () => {
    const errors = productionConfigurationErrors({
      ...validEnvironment,
      CLOUDINARY_PUBLIC_BASE_URL: "http://media.example.com"
    });
    expect(errors).toContain("CLOUDINARY_PUBLIC_BASE_URL must be an HTTPS URL when provided");
  });
});
