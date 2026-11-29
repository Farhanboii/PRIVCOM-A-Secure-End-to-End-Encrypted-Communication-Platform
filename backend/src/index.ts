import "dotenv/config";
import http from "http";
import { env } from "./config/env";
import { prisma } from "./config/prisma";
import { createApp } from "./app";
import { createSocketServer } from "./sockets";
import { logger } from "./utils/logger";

const app = createApp();
const server = http.createServer(app);
const io = createSocketServer(server);

const start = async () => {
  try {
    await prisma.$connect();
    server.listen(env.PORT, () => {
      logger.info(`PrivCom backend listening on port ${env.PORT}`);
    });
  } catch (error) {
    logger.error("Failed to start server", error);
    process.exit(1);
  }
};

// Open socket connections keep the HTTP server alive, so they are closed first.
// The database is disconnected last, after requests in progress have finished.
let shuttingDown = false;
const shutdown = (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`Received ${signal}. Closing server...`);
  setTimeout(() => {
    logger.error("Shutdown took too long. Exiting anyway.");
    process.exit(1);
  }, 10_000).unref();
  // Disconnects every socket, then closes the HTTP server.
  io.close(() => {
    void prisma.$disconnect().finally(() => process.exit(0));
  });
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

start();
