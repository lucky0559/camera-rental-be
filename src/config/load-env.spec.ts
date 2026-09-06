import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadDotEnv } from "./load-env";

describe("loadDotEnv", () => {
  it("loads simple, quoted, exported, and inline-comment values without overriding process env", () => {
    const directory = mkdtempSync(join(tmpdir(), "camera-rental-env-"));
    const filePath = join(directory, ".env");
    const originalExisting = process.env.CAMERA_RENTAL_EXISTING;
    delete process.env.CAMERA_RENTAL_QUOTED;
    delete process.env.CAMERA_RENTAL_EXPORTED;
    delete process.env.CAMERA_RENTAL_INLINE;
    process.env.CAMERA_RENTAL_EXISTING = "process-value";
    writeFileSync(filePath, [
      "# comment",
      "CAMERA_RENTAL_QUOTED=\"hello\\nworld\"",
      "export CAMERA_RENTAL_EXPORTED='exported value'",
      "CAMERA_RENTAL_INLINE=plain-value # trailing comment",
      "CAMERA_RENTAL_EXISTING=file-value",
      "not-an-assignment"
    ].join("\n"));

    try {
      loadDotEnv(filePath);
      expect(process.env.CAMERA_RENTAL_QUOTED).toBe("hello\nworld");
      expect(process.env.CAMERA_RENTAL_EXPORTED).toBe("exported value");
      expect(process.env.CAMERA_RENTAL_INLINE).toBe("plain-value");
      expect(process.env.CAMERA_RENTAL_EXISTING).toBe("process-value");
    } finally {
      rmSync(directory, { recursive: true, force: true });
      delete process.env.CAMERA_RENTAL_QUOTED;
      delete process.env.CAMERA_RENTAL_EXPORTED;
      delete process.env.CAMERA_RENTAL_INLINE;
      if (originalExisting === undefined) delete process.env.CAMERA_RENTAL_EXISTING; else process.env.CAMERA_RENTAL_EXISTING = originalExisting;
    }
  });
});
