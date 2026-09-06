import { randomBytes, scryptSync } from "node:crypto";

const password = process.argv[2] ?? process.env.ADMIN_PASSWORD;
if (!password) {
  console.error("Usage: node scripts/hash-admin-password.mjs '<password>'");
  process.exit(1);
}

const N = 32_768;
const r = 8;
const p = 1;
const salt = randomBytes(16);
const hash = scryptSync(password, salt, 64, { N, r, p, maxmem: 64 * 1024 * 1024 });
console.log(`scrypt$${N}$${r}$${p}$${salt.toString("base64url")}$${hash.toString("base64url")}`);
