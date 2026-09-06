import { selectEmailProvider } from "./core.module";
import { EmailProvider } from "./email.service";

describe("selectEmailProvider", () => {
  const providers = {
    logging: { send: jest.fn() } as unknown as EmailProvider,
    resend: { send: jest.fn() } as unknown as EmailProvider,
    brevo: { send: jest.fn() } as unknown as EmailProvider
  };

  it.each([
    [undefined, "logging"],
    ["log", "logging"],
    ["resend", "resend"],
    ["BREVO", "brevo"]
  ])("selects %s as %s", (name, expected) => {
    expect(selectEmailProvider(name, providers)).toBe(providers[expected as keyof typeof providers]);
  });

  it("rejects unsupported providers", () => {
    expect(() => selectEmailProvider("mailjet", providers)).toThrow("Unsupported EMAIL_PROVIDER: mailjet");
  });
});
