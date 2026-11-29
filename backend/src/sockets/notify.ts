import type { Server } from "socket.io";

type StoredMessage = {
  id: string;
  senderId: string;
  recipientId: string;
  ciphertext: string;
  messageType: string;
  ratchetHeader: unknown;
  sentAt: Date;
  metadata: unknown;
};

// Pushes a newly stored message to the recipient's open sockets. Used by both
// the REST endpoint and the message:encrypted socket event.
export const notifyMessageStored = (io: Server, message: StoredMessage) => {
  io.to(message.recipientId).emit("message:stored", {
    messageId: message.id,
    senderId: message.senderId,
    ciphertext: message.ciphertext,
    messageType: message.messageType,
    ratchetHeader: message.ratchetHeader,
    sentAt: message.sentAt,
    metadata: message.metadata,
  });
};
