-- Set when the recipient's new device could not decrypt a message and asked the
-- sender to send it again. Cleared once the sender has resent it.
ALTER TABLE "Message" ADD COLUMN "resendRequestedAt" TIMESTAMP(3);
