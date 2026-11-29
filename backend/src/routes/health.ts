import { Router } from "express";
import { prisma } from "../config/prisma";

export const healthRouter = Router();

healthRouter.get("/", async (_req, res) => {
  try {
    // Query a real table: a reachable database without migrations is not healthy.
    await prisma.user.count({ take: 1 });
    res.json({ status: "ok", database: "connected" });
  } catch {
    res.status(503).json({ status: "degraded", database: "unavailable or not migrated" });
  }
});
