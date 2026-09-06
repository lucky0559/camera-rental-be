import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Load a local .env file without overriding variables supplied by the process. */
export function loadDotEnv(filePath = resolve(process.cwd(), ".env")): void {
  if (!existsSync(filePath)) return;
  const source = readFileSync(filePath, "utf8");
  for (const line of source.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const assignment = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
    const separator = assignment.indexOf("=");
    if (separator <= 0) continue;
    const key = assignment.slice(0, separator).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key) || process.env[key] !== undefined) continue;
    process.env[key] = parseValue(assignment.slice(separator + 1).trim());
  }
}

function parseValue(value: string): string {
  if (value.length >= 2 && ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'")))) {
    const quote = value[0];
    const inner = value.slice(1, -1);
    if (quote === "'") return inner;
    return inner.replaceAll("\\n", "\n").replaceAll("\\r", "\r").replaceAll("\\t", "\t").replaceAll('\\"', '"').replaceAll("\\\\", "\\");
  }
  const comment = value.search(/\s+#/u);
  return comment >= 0 ? value.slice(0, comment).trimEnd() : value;
}
