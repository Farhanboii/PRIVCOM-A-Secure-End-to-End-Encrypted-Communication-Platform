import type { Express } from "express";
import { Router } from "express";
import { healthRouter } from "./health";
import { authRouter } from "./auth";
import { keyRouter } from "./keys";
import { messageRouter } from "./messages";
import { callRouter } from "./calls";
import { userRouter } from "./users";

export const registerHttpRoutes = (app: Express) => {
  const apiRouter = Router();

  apiRouter.use("/auth", authRouter);
  apiRouter.use("/keys", keyRouter);
  apiRouter.use("/messages", messageRouter);
  apiRouter.use("/calls", callRouter);
  apiRouter.use("/users", userRouter);
  apiRouter.use("/health", healthRouter);

  app.use("/api", apiRouter);
};
