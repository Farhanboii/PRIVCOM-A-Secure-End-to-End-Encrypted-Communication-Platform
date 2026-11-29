-- Attachment decryption keys must not be stored on the server.
-- They now travel inside the end-to-end encrypted message body.
ALTER TABLE "Attachment" DROP COLUMN "encryptionKey";
