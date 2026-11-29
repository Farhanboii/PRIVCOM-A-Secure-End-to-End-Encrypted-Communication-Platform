import type { Express } from "express";
import { Router } from "express";
import { healthRouter } from "./health";
import { authRouter } from "./auth";
import { userRouter } from "./users";

export const registerHttpRoutes = (app: Express) => {
  const apiRouter = Router();

  apiRouter.use("/auth", authRouter);
  apiRouter.use("/users", userRouter);
  apiRouter.use("/health", healthRouter);

  app.use("/api", apiRouter);
};
