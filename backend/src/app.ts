import cors from "cors";
import express from "express";
import helmet from "helmet";
import { env } from "./config/env";
import { errorHandler } from "./middlewares/errorHandler";
import { notFoundHandler } from "./middlewares/notFoundHandler";
import { globalLimiter } from "./middlewares/rateLimiters";
import { registerHttpRoutes } from "./routes";

export const createApp = () => {
  const app = express();

  // Trust exactly one reverse proxy (for example Nginx terminating TLS) so that
  // rate limits use the real client IP from X-Forwarded-For.
  app.set("trust proxy", env.TRUST_PROXY);

  app.use(globalLimiter);
  app.use(helmet());
  // The client sends tokens in the Authorization header, not cookies, so
  // credentialed CORS is not needed.
  app.use(cors({ origin: env.CLIENT_ORIGINS }));
  app.use(express.json({ limit: "1mb" }));

  registerHttpRoutes(app);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};
