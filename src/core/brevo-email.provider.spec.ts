import { BrevoEmailProvider, EmailMessage } from "./email.service";

const message: EmailMessage = {
  templateKey: "booking_requested",
  to: "customer@example.com",
  entityType: "booking_request",
  entityId: "booking_1",
  idempotencyKey: "booking:booking_1:requested",
  subject: "Request received",
  text: "Request received",
  html: "<p>Request received</p>"
};

describe("BrevoEmailProvider", () => {
  const previousApiKey = process.env.BREVO_API_KEY;
  const previousFrom = process.env.EMAIL_FROM;
  const previousReplyTo = process.env.EMAIL_REPLY_TO;
  const previousTimeout = process.env.EMAIL_TIMEOUT_MS;
  const previousFetch = global.fetch;

  beforeEach(() => {
    process.env.BREVO_API_KEY = "xkeysib-test-key";
    process.env.EMAIL_FROM = 'Camera Rental <hello@updates.example.com>';
    process.env.EMAIL_REPLY_TO = "support@example.com";
    process.env.EMAIL_TIMEOUT_MS = "1000";
    global.fetch = jest.fn() as unknown as typeof fetch;
  });

  afterEach(() => {
    if (previousApiKey === undefined) delete process.env.BREVO_API_KEY; else process.env.BREVO_API_KEY = previousApiKey;
    if (previousFrom === undefined) delete process.env.EMAIL_FROM; else process.env.EMAIL_FROM = previousFrom;
    if (previousReplyTo === undefined) delete process.env.EMAIL_REPLY_TO; else process.env.EMAIL_REPLY_TO = previousReplyTo;
    if (previousTimeout === undefined) delete process.env.EMAIL_TIMEOUT_MS; else process.env.EMAIL_TIMEOUT_MS = previousTimeout;
    global.fetch = previousFetch;
  });

  it("sends inline text and HTML content through the Brevo API", async () => {
    const fetchMock = global.fetch as jest.MockedFunction<typeof fetch>;
    fetchMock.mockResolvedValue({ ok: true, status: 201, json: async () => ({ messageId: "<brevo-message-1>" }) } as Response);

    await expect(new BrevoEmailProvider().send(message)).resolves.toEqual({ providerMessageId: "<brevo-message-1>" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.brevo.com/v3/smtp/email");
    expect(request?.method).toBe("POST");
    expect(request?.headers).toEqual({ accept: "application/json", "api-key": "xkeysib-test-key", "content-type": "application/json" });
    expect(JSON.parse(request?.body as string)).toEqual({
      sender: { name: "Camera Rental", email: "hello@updates.example.com" },
      to: [{ email: "customer@example.com" }],
      subject: "Request received",
      textContent: "Request received",
      htmlContent: "<p>Request received</p>",
      replyTo: { email: "support@example.com" }
    });
  });

  it("fails closed when the API key is missing", async () => {
    delete process.env.BREVO_API_KEY;
    await expect(new BrevoEmailProvider().send(message)).rejects.toThrow("BREVO_API_KEY is not configured.");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("surfaces provider failures and malformed success responses", async () => {
    const fetchMock = global.fetch as jest.MockedFunction<typeof fetch>;
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({}) } as Response);
    await expect(new BrevoEmailProvider().send(message)).rejects.toThrow("Brevo returned HTTP 429.");

    fetchMock.mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({}) } as Response);
    await expect(new BrevoEmailProvider().send(message)).rejects.toThrow("Brevo did not return a message ID.");
  });
});
