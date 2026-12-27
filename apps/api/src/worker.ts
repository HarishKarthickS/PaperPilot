import express from "express";
import { connectDatabase } from "./config/database.js";
import { ragEnabled } from "./config/env.js";
import { logger } from "./config/logger.js";
import { startWorkers } from "./workers/processors.js";

async function startWorkerProcess() {
  await connectDatabase();
  if (ragEnabled()) {
    const { ensureRagSchema } = await import("./services/rag/db.js");
    await ensureRagSchema();
  }
  const workers = startWorkers();
  logger.info({ count: workers.length }, "PaperPilot workers listening");

  // A real job request can wake this free demo through its health endpoint.
  // Continuous background processing still needs an always-on worker plan.
  const app = express();
  app.get("/health", (_req, res) => res.json({ service: "vedaai-worker", status: "healthy" }));
  
  const port = Number(process.env.PORT || 4001);
  app.listen(port, "0.0.0.0", () => {
    logger.info(`Worker health server listening on port ${port}`);
  });
}

startWorkerProcess().catch((error) => {
  logger.fatal(error, "Worker failed to start");
  process.exit(1);
});
