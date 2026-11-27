import { EmailMessage, ResendEmailProvider } from "./email.service";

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

describe("ResendEmailProvider", () => {
  const previousApiKey = process.env.RESEND_API_KEY;
  const previousFrom = process.env.EMAIL_FROM;
  const previousReplyTo = process.env.EMAIL_REPLY_TO;
  const previousTimeout = process.env.EMAIL_TIMEOUT_MS;
  const previousFetch = global.fetch;

  beforeEach(() => {
    process.env.RESEND_API_KEY = "re_test_key";
    process.env.EMAIL_FROM = "Camera Rental <hello@updates.example.com>";
    process.env.EMAIL_REPLY_TO = "support@example.com";
    process.env.EMAIL_TIMEOUT_MS = "1000";
    global.fetch = jest.fn() as unknown as typeof fetch;
  });

  afterEach(() => {
    if (previousApiKey === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = previousApiKey;
    if (previousFrom === undefined) delete process.env.EMAIL_FROM; else process.env.EMAIL_FROM = previousFrom;
    if (previousReplyTo === undefined) delete process.env.EMAIL_REPLY_TO; else process.env.EMAIL_REPLY_TO = previousReplyTo;
    if (previousTimeout === undefined) delete process.env.EMAIL_TIMEOUT_MS; else process.env.EMAIL_TIMEOUT_MS = previousTimeout;
    global.fetch = previousFetch;
  });

  it("sends text, HTML, and reply-to through the Resend API", async () => {
    const fetchMock = global.fetch as jest.MockedFunction<typeof fetch>;
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: "resend-message-1" }) } as Response);

    await expect(new ResendEmailProvider().send(message)).resolves.toEqual({ providerMessageId: "resend-message-1" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    expect(request?.method).toBe("POST");
    expect(request?.headers).toEqual({ authorization: "Bearer re_test_key", "content-type": "application/json" });
    expect(JSON.parse(request?.body as string)).toEqual({
      from: "Camera Rental <hello@updates.example.com>",
      to: ["customer@example.com"],
      subject: "Request received",
      text: "Request received",
      html: "<p>Request received</p>",
      reply_to: "support@example.com"
    });
  });

  it("fails closed when the API key is missing", async () => {
    delete process.env.RESEND_API_KEY;
    await expect(new ResendEmailProvider().send(message)).rejects.toThrow("RESEND_API_KEY is not configured.");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("surfaces provider failures and malformed success responses", async () => {
    const fetchMock = global.fetch as jest.MockedFunction<typeof fetch>;
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({}) } as Response);
    await expect(new ResendEmailProvider().send(message)).rejects.toThrow("Resend returned HTTP 429.");

    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) } as Response);
    await expect(new ResendEmailProvider().send(message)).rejects.toThrow("Resend did not return a message ID.");
  });
});
