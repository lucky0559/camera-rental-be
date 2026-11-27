const errors = [];
const env = process.env;

if (env.PERSISTENCE_MODE !== "prisma") errors.push("PERSISTENCE_MODE must be prisma");
if (!env.DATABASE_URL?.trim()) errors.push("DATABASE_URL is required");
if (!isDeployedHttps(env.FRONTEND_ORIGIN)) errors.push("FRONTEND_ORIGIN must be a deployed HTTPS origin");
if (!env.ADMIN_PASSWORD_HASH?.startsWith("scrypt$")) errors.push("ADMIN_PASSWORD_HASH must be an scrypt verifier");
const emailProvider = env.EMAIL_PROVIDER?.trim().toLowerCase();
if (emailProvider !== "resend" && emailProvider !== "brevo") errors.push("EMAIL_PROVIDER must be resend or brevo");
if (!env.EMAIL_FROM?.includes("@")) errors.push("EMAIL_FROM must contain a sender address");
if (emailProvider === "resend" && !env.RESEND_API_KEY?.trim()) errors.push("RESEND_API_KEY is required when EMAIL_PROVIDER=resend");
if (emailProvider === "brevo" && !env.BREVO_API_KEY?.trim()) errors.push("BREVO_API_KEY is required when EMAIL_PROVIDER=brevo");
const storageProvider = env.STORAGE_PROVIDER?.trim().toLowerCase();
if (storageProvider !== "cloudinary") errors.push("STORAGE_PROVIDER must be cloudinary");
if (storageProvider === "cloudinary") {
  if (!env.CLOUDINARY_CLOUD_NAME?.trim()) errors.push("CLOUDINARY_CLOUD_NAME is required");
  if (!env.CLOUDINARY_API_KEY?.trim()) errors.push("CLOUDINARY_API_KEY is required");
  if (!env.CLOUDINARY_API_SECRET?.trim()) errors.push("CLOUDINARY_API_SECRET is required");
  if (env.CLOUDINARY_PUBLIC_BASE_URL && !isHttps(env.CLOUDINARY_PUBLIC_BASE_URL)) errors.push("CLOUDINARY_PUBLIC_BASE_URL must be an HTTPS URL when provided");
}

if (errors.length) {
  console.error(`Production configuration invalid:\n- ${errors.join("\n- ")}`);
  process.exitCode = 1;
} else {
  console.log("Production configuration is complete (secrets not printed).");
}

function isDeployedHttps(value) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  } catch {
    return false;
  }
}

function isHttps(value) {
  if (!value) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}
