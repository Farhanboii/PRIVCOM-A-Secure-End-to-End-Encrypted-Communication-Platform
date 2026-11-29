import { MessageType } from "@prisma/client";
import { z } from "zod";

// The attachment's decryption key is not accepted here. It travels inside the
// end-to-end encrypted message body, so the server can never open the file.
const attachmentSchema = z.object({
  mediaType: z.string().min(1).max(128),
  storageUrl: z.string().url().max(2048),
  encryptionNonce: z.string().min(16).max(256),
  sizeBytes: z.number().int().positive(),
});

export const sendMessageSchema = z.object({
  recipientId: z.string().cuid(),
  ciphertext: z.string().min(1).max(65536),
  messageType: z.nativeEnum(MessageType).default(MessageType.TEXT),
  ratchetHeader: z.record(z.string(), z.any()).optional(),
  // Metadata is stored unencrypted. Clients must never put message content in it.
  metadata: z.record(z.string(), z.any()).optional(),
  attachment: attachmentSchema.optional(),
});

export const resendRequestSchema = z.object({
  messageIds: z.array(z.string().cuid()).min(1).max(100),
  // The identity key of the device asking. Only the account's current device
  // gets messages resent; older devices still signed in are ignored.
  identityKeyPublic: z.string().min(32).max(256),
});

export const conversationParamsSchema = z.object({
  userId: z.string().cuid(),
});

export const conversationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const ackParamsSchema = z.object({
  messageId: z.string().cuid(),
});

export const ackBodySchema = z.object({
  status: z.enum(["delivered", "read"]),
});
