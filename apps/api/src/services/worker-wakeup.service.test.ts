import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const fixture = vi.hoisted(() => ({ env: { WORKER_PUBLIC_ORIGIN: undefined as string | undefined }, warn: vi.fn() }));
vi.mock("../config/env.js", () => ({ env: fixture.env }));
vi.mock("../config/logger.js", () => ({ logger: { warn: fixture.warn } }));
describe("on-demand free worker wakeup", () => {
  beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); fixture.env.WORKER_PUBLIC_ORIGIN = undefined; });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  it("does nothing without an explicitly configured worker", async () => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    await (await import("./worker-wakeup.service.js")).wakeWorker();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("sends only a bounded health request and coalesces a burst of queued jobs", async () => {
    fixture.env.WORKER_PUBLIC_ORIGIN = "https://worker.example/base";
    const cancel = vi.fn(); const fetcher = vi.fn(async () => ({ ok: true, body: { cancel } })); vi.stubGlobal("fetch", fetcher);
    let now = 1_000_000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const { wakeWorker } = await import("./worker-wakeup.service.js");
    await Promise.all([wakeWorker(), wakeWorker(), wakeWorker()]);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(new URL("https://worker.example/health"), { signal: expect.any(AbortSignal), redirect: "error" });
    expect(cancel).toHaveBeenCalledOnce();
    now += 20_001; await wakeWorker(); expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("keeps a saved job successful when wakeup fails and logs no credentials or URL", async () => {
    fixture.env.WORKER_PUBLIC_ORIGIN = "https://worker.example";
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("private upstream details"); }));
    await expect((await import("./worker-wakeup.service.js")).wakeWorker()).resolves.toBeUndefined();
    expect(fixture.warn).toHaveBeenCalledExactlyOnceWith("Worker wake request could not complete; the queued job is retained");
  });
});
