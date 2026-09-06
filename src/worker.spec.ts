import { runWorkerCycle } from "./worker";

describe("worker cycle", () => {
  it("flushes scheduler-created outbox rows before claiming and forwards the lease transaction", async () => {
    const transaction = {};
    const bookingService = { runScheduledNotifications: jest.fn().mockResolvedValue(2) };
    const emailService = { processQueued: jest.fn().mockResolvedValue(2) };
    const persistence = {
      withWorkerLease: jest.fn(async (task: (tx: typeof transaction) => Promise<unknown>) => ({ acquired: true, result: await task(transaction) })),
      flush: jest.fn().mockResolvedValue(undefined)
    };

    const result = await runWorkerCycle({ bookingService: bookingService as never, emailService: emailService as never, persistence: persistence as never });

    expect(result).toEqual({ queued: 2, sent: 2 });
    expect(bookingService.runScheduledNotifications).toHaveBeenCalledWith(transaction);
    expect(persistence.flush).toHaveBeenNthCalledWith(1, transaction);
    expect(emailService.processQueued).toHaveBeenCalledWith(20, transaction);
    expect(persistence.flush).toHaveBeenNthCalledWith(2, transaction);
  });

  it("returns an empty result when another worker owns the lease", async () => {
    const bookingService = { runScheduledNotifications: jest.fn() };
    const emailService = { processQueued: jest.fn() };
    const persistence = {
      withWorkerLease: jest.fn().mockResolvedValue({ acquired: false }),
      flush: jest.fn()
    };

    const result = await runWorkerCycle({ bookingService: bookingService as never, emailService: emailService as never, persistence: persistence as never });

    expect(result).toEqual({ queued: 0, sent: 0 });
    expect(bookingService.runScheduledNotifications).not.toHaveBeenCalled();
    expect(persistence.flush).not.toHaveBeenCalled();
  });
});
