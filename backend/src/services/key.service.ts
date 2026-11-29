import { prisma } from "../config/prisma";
import { ApiError } from "../middlewares/errorHandler";

type OneTimePreKeyInput = { keyId: number; publicKey: string };

type RegisterKeyInput = {
  deviceLabel?: string;
  registrationId: number;
  identityKeyPublic: string;
  signedPreKeyPublic: string;
  signedPreKeySignature: string;
  signedPreKeyId?: number;
  oneTimePreKeys: OneTimePreKeyInput[];
};

const latestBundle = (userId: string) =>
  prisma.keyBundle.findFirst({ where: { userId }, orderBy: { lastUploadedAt: "desc" } });

export class KeyService {
  // Replaces the user's bundle. This happens when a browser creates a new identity
  // (first login on a device), so the account's identity key is updated as well
  // and the two can never disagree.
  static async registerBundle(userId: string, payload: RegisterKeyInput) {
    return prisma.$transaction(async (tx) => {
      const bundle = await tx.keyBundle.create({
        data: {
          userId,
          deviceLabel: payload.deviceLabel ?? null,
          registrationId: payload.registrationId,
          identityKeyPublic: payload.identityKeyPublic,
          signedPreKeyPublic: payload.signedPreKeyPublic,
          signedPreKeySignature: payload.signedPreKeySignature,
          signedPreKeyId: payload.signedPreKeyId ?? 1,
          oneTimePreKeys: {
            createMany: {
              data: payload.oneTimePreKeys.map((key) => ({ keyId: key.keyId, publicKey: key.publicKey })),
            },
          },
        },
        include: { oneTimePreKeys: true },
      });

      await tx.keyBundle.deleteMany({ where: { userId, NOT: { id: bundle.id } } });
      await tx.user.update({ where: { id: userId }, data: { identityKeyPublic: payload.identityKeyPublic } });

      return bundle;
    });
  }

  // Adds one-time pre-keys to the current bundle without replacing it.
  static async addOneTimePreKeys(userId: string, keys: OneTimePreKeyInput[]) {
    const bundle = await latestBundle(userId);
    if (!bundle) {
      throw new ApiError(404, "Register a key bundle first");
    }
    const created = await prisma.oneTimePreKey.createMany({
      data: keys.map((key) => ({ bundleId: bundle.id, keyId: key.keyId, publicKey: key.publicKey })),
      skipDuplicates: true,
    });
    return { added: created.count, remaining: await KeyService.remainingPreKeys(bundle.id) };
  }

  static async remainingPreKeys(bundleId: string) {
    return prisma.oneTimePreKey.count({ where: { bundleId, consumed: false } });
  }

  // Lets a client check what the server holds for it, so it only uploads keys
  // when something is missing.
  static async getStatus(userId: string) {
    const bundle = await latestBundle(userId);
    if (!bundle) {
      return { hasBundle: false as const };
    }
    const maxKey = await prisma.oneTimePreKey.aggregate({
      where: { bundleId: bundle.id },
      _max: { keyId: true },
    });
    return {
      hasBundle: true as const,
      identityKeyPublic: bundle.identityKeyPublic,
      registrationId: bundle.registrationId,
      signedPreKeyId: bundle.signedPreKeyId,
      remainingOneTimePreKeys: await KeyService.remainingPreKeys(bundle.id),
      maxOneTimePreKeyId: maxKey._max.keyId ?? 0,
    };
  }

  // The identity key a user's current device published. Unlike consumeBundle it
  // claims no pre-key, so clients can call it to notice a contact's new device
  // before they encrypt to the old one.
  static async getIdentity(userId: string) {
    const bundle = await latestBundle(userId);
    if (!bundle) {
      throw new ApiError(404, "No key bundle available for user");
    }
    return { userId, identityKeyPublic: bundle.identityKeyPublic, publishedAt: bundle.lastUploadedAt };
  }

  static async consumeBundle(userId: string) {
    const bundle = await latestBundle(userId);
    if (!bundle) {
      throw new ApiError(404, "No key bundle available for user");
    }

    // Claim one unused pre-key in a single statement. FOR UPDATE SKIP LOCKED
    // stops two concurrent requests from receiving the same key.
    const claimed = await prisma.$queryRaw<{ keyId: number; publicKey: string }[]>`
      UPDATE "OneTimePreKey"
      SET "consumed" = true, "consumedAt" = now()
      WHERE "id" = (
        SELECT "id" FROM "OneTimePreKey"
        WHERE "bundleId" = ${bundle.id} AND "consumed" = false
        ORDER BY "keyId" ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "keyId", "publicKey"`;

    const preKey = claimed[0] ?? null;

    return {
      userId: bundle.userId,
      bundleId: bundle.id,
      identityKeyPublic: bundle.identityKeyPublic,
      registrationId: bundle.registrationId,
      signedPreKeyPublic: bundle.signedPreKeyPublic,
      signedPreKeyId: bundle.signedPreKeyId,
      signedPreKeySignature: bundle.signedPreKeySignature,
      oneTimePreKey: preKey ? { keyId: preKey.keyId, publicKey: preKey.publicKey } : null,
    };
  }
}
