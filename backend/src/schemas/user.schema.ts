import { z } from "zod";

export const userSearchQuerySchema = z.object({
  email: z.string().email(),
});
