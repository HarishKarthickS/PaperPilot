import { env } from "../config/env.js";
import { logger } from "../config/logger.js";

let lastAttempt: number | undefined;

/** A user's queued job may wake the free demo worker. This is not a scheduled keepalive. */
export async function wakeWorker(): Promise<void> {
  if (!env.WORKER_PUBLIC_ORIGIN) return;
  const now = Date.now();
  if (lastAttempt !== undefined && now - lastAttempt < 20_000) return;
  lastAttempt = now;
  try {
    const response = await fetch(new URL("/health", env.WORKER_PUBLIC_ORIGIN), {
      signal: AbortSignal.timeout(10_000), redirect: "error",
    });
    await response.body?.cancel();
    if (!response.ok) logger.warn({ statusCode: response.status }, "Worker wake request did not reach a ready worker; the queued job is retained");
  } catch {
    // A cold start may outlast the request. Keep the durable queue entry and do not fail the user's saved work.
    logger.warn("Worker wake request could not complete; the queued job is retained");
  }
}
