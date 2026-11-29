import { Router } from "express";
import { AuthController } from "../controllers/auth.controller";
import { authenticate } from "../middlewares/authenticate";
import { loginLimiter, registerLimiter } from "../middlewares/rateLimiters";
import { validate } from "../middlewares/validate";
import { loginSchema, refreshSchema, registerSchema } from "../schemas/auth.schema";

export const authRouter = Router();

authRouter.post("/register", registerLimiter, validate(registerSchema), AuthController.register);
authRouter.post("/login", validate(loginSchema), loginLimiter, AuthController.login);
authRouter.post("/refresh", validate(refreshSchema), AuthController.refresh);
authRouter.post("/logout", validate(refreshSchema), AuthController.logout);
authRouter.get("/me", authenticate, AuthController.me);
