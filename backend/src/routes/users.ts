import { Router } from "express";
import { authenticate } from "../middlewares/authenticate";
import { validate } from "../middlewares/validate";
import { userSearchQuerySchema } from "../schemas/user.schema";
import { UserController } from "../controllers/user.controller";

export const userRouter = Router();

userRouter.get(
  "/search",
  authenticate,
  validate(userSearchQuerySchema, "query"),
  UserController.searchByEmail,
);
