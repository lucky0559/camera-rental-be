type Environment = Record<string, string | undefined>;

/** Returns actionable configuration errors for a production API or worker. */
export function productionConfigurationErrors(environment: Environment = process.env): string[] {
  const errors: string[] = [];
  if (environment.PERSISTENCE_MODE !== "prisma") errors.push("PERSISTENCE_MODE must be prisma");
  if (!environment.DATABASE_URL?.trim()) errors.push("DATABASE_URL is required");
  if (!environment.FRONTEND_ORIGIN?.trim() || isLocalOrigin(environment.FRONTEND_ORIGIN)) errors.push("FRONTEND_ORIGIN must be a deployed HTTPS origin");
  if (!environment.ADMIN_PASSWORD_HASH?.startsWith("scrypt$")) errors.push("ADMIN_PASSWORD_HASH must be an scrypt verifier");
  const emailProvider = environment.EMAIL_PROVIDER?.trim().toLowerCase();
  if (emailProvider !== "resend" && emailProvider !== "brevo") errors.push("EMAIL_PROVIDER must be resend or brevo");
  if (!environment.EMAIL_FROM?.includes("@")) errors.push("EMAIL_FROM must contain a sender address");
  if (emailProvider === "resend" && !environment.RESEND_API_KEY?.trim()) errors.push("RESEND_API_KEY is required when EMAIL_PROVIDER=resend");
  if (emailProvider === "brevo" && !environment.BREVO_API_KEY?.trim()) errors.push("BREVO_API_KEY is required when EMAIL_PROVIDER=brevo");
  const storageProvider = environment.STORAGE_PROVIDER?.trim().toLowerCase();
  if (storageProvider !== "cloudinary") errors.push("STORAGE_PROVIDER must be cloudinary");
  if (storageProvider === "cloudinary") {
    if (!environment.CLOUDINARY_CLOUD_NAME?.trim()) errors.push("CLOUDINARY_CLOUD_NAME is required");
    if (!environment.CLOUDINARY_API_KEY?.trim()) errors.push("CLOUDINARY_API_KEY is required");
    if (!environment.CLOUDINARY_API_SECRET?.trim()) errors.push("CLOUDINARY_API_SECRET is required");
    if (environment.CLOUDINARY_PUBLIC_BASE_URL && !isHttpsUrl(environment.CLOUDINARY_PUBLIC_BASE_URL)) {
      errors.push("CLOUDINARY_PUBLIC_BASE_URL must be an HTTPS URL when provided");
    }
  }
  return errors;
}

export function assertProductionConfiguration(environment: Environment = process.env): void {
  const errors = productionConfigurationErrors(environment);
  if (errors.length) throw new Error(`Production configuration invalid: ${errors.join("; ")}`);
}

function isLocalOrigin(value?: string): boolean {
  if (!value) return true;
  try {
    const url = new URL(value);
    return url.protocol !== "https:" || ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  } catch {
    return true;
  }
}

function isHttpsUrl(value?: string): boolean {
  if (!value) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}
