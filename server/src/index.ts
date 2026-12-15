import mongoose from "mongoose";
import { app } from "./app.js";
import { env } from "./config/env.js";
import { startOutboxWorker, stopOutboxWorker } from "./jobs/outbox.js";

await mongoose.connect(env.MONGODB_URI);
startOutboxWorker();
const server = app.listen(env.PORT, () => {
  console.info(`ProjectFlow API listening on port ${env.PORT}`);
});

async function shutdown(signal: string) {
  console.info(`${signal} received; shutting down`);
  stopOutboxWorker();
  server.close(async (error) => {
    if (error) {
      console.error("HTTP server shutdown failed", error);
      process.exitCode = 1;
    }

    try {
      await mongoose.disconnect();
    } catch (disconnectError) {
      console.error("Database shutdown failed", disconnectError);
      process.exitCode = 1;
    }
  });
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
