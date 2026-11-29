import { MessageType, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { ApiError } from "../middlewares/errorHandler";

type SendMessageInput = {
  recipientId: string;
  ciphertext: string;
  messageType: MessageType;
  ratchetHeader?: Prisma.InputJsonValue;
  metadata?: Prisma.InputJsonValue;
  attachment?: {
    mediaType: string;
    storageUrl: string;
    encryptionNonce: string;
    sizeBytes: number;
  };
};

// A resent message names the original in metadata.resendOf.
const resendOfSchema = z.object({ resendOf: z.string().cuid() });

const resendOf = (metadata: unknown) => {
  if (!metadata || typeof metadata !== "object" || !("resendOf" in metadata)) return null;
  const parsed = resendOfSchema.safeParse(metadata);
  if (!parsed.success) {
    throw new ApiError(400, "Invalid resend");
  }
  return parsed.data.resendOf;
};

export class MessageService {
  static async sendMessage(senderId: string, payload: SendMessageInput) {
    const recipient = await prisma.user.findUnique({ where: { id: payload.recipientId } });
    if (!recipient) {
      throw new ApiError(404, "Recipient not found");
    }
    const originalId = resendOf(payload.metadata);

    return prisma.$transaction(async (tx) => {
      if (originalId) {
        // Only the original sender can resend, to the same recipient, and only a
        // message the recipient asked for. Each request is answered once.
        const answered = await tx.message.updateMany({
          where: {
            id: originalId,
            senderId,
            recipientId: payload.recipientId,
            resendRequestedAt: { not: null },
          },
          data: { resendRequestedAt: null },
        });
        if (answered.count !== 1) {
          throw new ApiError(400, "Invalid resend");
        }
      }
      return MessageService.createMessage(tx, senderId, payload);
    });
  }

  private static createMessage(tx: Prisma.TransactionClient, senderId: string, payload: SendMessageInput) {
    return tx.message.create({
      data: {
        senderId,
        recipientId: payload.recipientId,
        ciphertext: payload.ciphertext,
        messageType: payload.messageType,
        ...(payload.ratchetHeader !== undefined ? { ratchetHeader: payload.ratchetHeader } : {}),
        ...(payload.metadata !== undefined ? { metadata: payload.metadata } : {}),
        ...(payload.attachment
          ? {
              attachment: {
                create: {
                  mediaType: payload.attachment.mediaType,
                  storageUrl: payload.attachment.storageUrl,
                  encryptionNonce: payload.attachment.encryptionNonce,
                  sizeBytes: payload.attachment.sizeBytes,
                },
              },
            }
          : {}),
      },
      include: {
        attachment: true,
      },
    });
  }

  // Marks messages the recipient's device could not decrypt, so their senders
  // send them again. Only messages sent after the recipient published its current
  // keys qualify: those were encrypted for a device it no longer has. Older
  // history is not resent, so someone who takes over an account and gets a new
  // key approved still can't pull the past conversation. Only the device holding
  // the account's current keys can ask: an older device still signed in can't
  // read the new messages either, and its requests would only produce duplicate
  // copies. Each message is resent at most once, and resent messages are never
  // requested again, which stops loops.
  static async requestResends(userId: string, messageIds: string[], identityKeyPublic: string) {
    const bundle = await prisma.keyBundle.findFirst({ where: { userId }, orderBy: { lastUploadedAt: "desc" } });
    if (!bundle || bundle.identityKeyPublic !== identityKeyPublic) {
      return [];
    }
    const alreadyResent = await prisma.$queryRaw<{ id: string }[]>`
      SELECT "metadata"->>'resendOf' AS id FROM "Message"
      WHERE "recipientId" = ${userId} AND "metadata"->>'resendOf' = ANY(${messageIds})`;
    const resent = new Set(alreadyResent.map(({ id }) => id));
    const candidates = await prisma.message.findMany({
      where: {
        id: { in: messageIds },
        recipientId: userId,
        resendRequestedAt: null,
        serverDeletedAt: null,
        sentAt: { gte: bundle.lastUploadedAt },
      },
      select: { id: true, senderId: true, metadata: true },
    });
    const eligible = candidates.filter((message) => {
      const metadata = message.metadata as Record<string, unknown> | null;
      return (!metadata || !("resendOf" in metadata)) && !resent.has(message.id);
    });
    if (eligible.length > 0) {
      await prisma.message.updateMany({
        where: { id: { in: eligible.map((message) => message.id) }, resendRequestedAt: null },
        data: { resendRequestedAt: new Date() },
      });
    }
    return eligible.map(({ id, senderId }) => ({ id, senderId }));
  }

  static async getConversation(userId: string, peerId: string, limit = 50) {
    const messages = await prisma.message.findMany({
      where: {
        OR: [
          { senderId: userId, recipientId: peerId },
          { senderId: peerId, recipientId: userId },
        ],
      },
      orderBy: { sentAt: "desc" },
      take: limit,
      include: {
        attachment: true,
      },
    });

    return messages;
  }

  static async getRecentConversations(userId: string, limit = 50) {
    const recentMessages = await prisma.message.findMany({
      where: {
        OR: [{ senderId: userId }, { recipientId: userId }],
      },
      orderBy: { sentAt: "desc" },
      take: limit * 2,
    });

    const conversations = new Map<
      string,
      (typeof recentMessages)[number]
    >();

    for (const message of recentMessages) {
      const peerId = message.senderId === userId ? message.recipientId : message.senderId;
      if (!conversations.has(peerId)) {
        conversations.set(peerId, message);
      }
      if (conversations.size >= limit) {
        break;
      }
    }

    const peerIds = Array.from(conversations.keys());
    if (peerIds.length === 0) {
      return [];
    }

    const peers = await prisma.user.findMany({
      where: { id: { in: peerIds } },
      select: { id: true, username: true, displayName: true, email: true, avatarUrl: true },
    });
    const peerMap = new Map(peers.map((peer) => [peer.id, peer]));

    return peerIds.map((peerId) => ({
      peer: peerMap.get(peerId),
      lastMessage: conversations.get(peerId),
    }));
  }

  static async acknowledgeMessage(
    userId: string,
    messageId: string,
    status: "delivered" | "read",
  ) {
    const message = await prisma.message.findUnique({ where: { id: messageId } });
    if (!message || (message.recipientId !== userId && message.senderId !== userId)) {
      throw new ApiError(404, "Message not found");
    }
    // Only the recipient can confirm delivery or reading.
    if (message.recipientId !== userId) {
      throw new ApiError(403, "Only the recipient can acknowledge a message");
    }

    const data: Prisma.MessageUpdateInput = {};

    if (status === "delivered" && !message.deliveredAt) {
      data.deliveredAt = new Date();
    }

    if (status === "read") {
      const now = new Date();
      data.readAt = now;
      // A message that was read was also delivered.
      if (!message.deliveredAt) data.deliveredAt = now;
    }

    const updated = await prisma.message.update({
      where: { id: messageId },
      data,
      include: { attachment: true },
    });

    return updated;
  }
}
