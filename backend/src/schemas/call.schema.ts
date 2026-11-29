import { z } from "zod";

export const startCallSchema = z.object({
  recipientId: z.string().cuid(),
  offerSdp: z.string().min(10).max(20000),
});

export const updateCallParamsSchema = z.object({
  callId: z.string().cuid(),
});

export const updateCallBodySchema = z.object({
  status: z.enum(["RINGING", "ACTIVE", "ENDED", "FAILED"]),
  answerSdp: z.string().min(10).max(20000).optional(),
});
