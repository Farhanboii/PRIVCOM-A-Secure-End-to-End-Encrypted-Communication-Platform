import type { User } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../middlewares/errorHandler";
import { signAccessToken } from "../utils/jwt";
import { hashPassword, verifyPassword } from "../utils/password";
import { generateRefreshToken, hashRefreshToken } from "../utils/tokens";

const REFRESH_TOKEN_TTL_DAYS = 30;

// bcrypt hash of a random string. Comparing against it when the email is unknown
// makes failed logins take the same time whether or not the account exists.
const DUMMY_PASSWORD_HASH = "$2b$12$RVhTQmvVvukOr3prwKVNf.VN0EKjYRWrBeh0J66jf7zr6nqZP0bXa";

const sessionExpireDate = () => new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

const sanitizeUser = (user: User) => {
  const { passwordHash, ...safe } = user;
  return safe;
};

const buildTokenPayload = (user: User, sessionId: string) => ({
  sub: user.id,
  sid: sessionId,
  email: user.email,
  username: user.username,
  displayName: user.displayName,
});

type ClientContext = { userAgent?: string; ipAddress?: string };

const startSession = async (user: User, context: ClientContext) => {
  const refreshToken = generateRefreshToken();
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      refreshToken: hashRefreshToken(refreshToken),
      userAgent: context.userAgent ?? null,
      ipAddress: context.ipAddress ?? null,
      expiresAt: sessionExpireDate(),
    },
  });
  const accessToken = signAccessToken(buildTokenPayload(user, session.id));
  return { user: sanitizeUser(user), tokens: { accessToken, refreshToken } };
};

export class AuthService {
  static async register(
    data: {
      email: string;
      username: string;
      password: string;
      displayName?: string;
      identityKeyPublic: string;
      notificationPubKey?: string;
    },
    context: ClientContext,
  ) {
    const hashed = await hashPassword(data.password);
    try {
      const user = await prisma.user.create({
        data: {
          email: data.email,
          username: data.username,
          passwordHash: hashed,
          displayName: data.displayName ?? null,
          identityKeyPublic: data.identityKeyPublic,
          notificationPubKey: data.notificationPubKey ?? null,
        },
      });
      return startSession(user, context);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ApiError(409, "Email or username already in use");
      }
      throw error;
    }
  }

  static async login(data: { email: string; password: string }, context: ClientContext) {
    const user = await prisma.user.findUnique({ where: { email: data.email } });
    const match = await verifyPassword(data.password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
    if (!user || !match) {
      throw new ApiError(401, "Invalid credentials");
    }
    return startSession(user, context);
  }

  static async refresh(refreshToken: string) {
    const session = await prisma.session.findUnique({
      where: { refreshToken: hashRefreshToken(refreshToken) },
      include: { user: true },
    });
    if (!session || session.expiresAt < new Date()) {
      throw new ApiError(401, "Invalid refresh token");
    }

    const newRefreshToken = generateRefreshToken();
    // updateMany with the old hash in the filter makes rotation atomic: if two
    // requests race with the same token, only one of them gets a new one.
    const rotated = await prisma.session.updateMany({
      where: { id: session.id, refreshToken: hashRefreshToken(refreshToken) },
      data: { refreshToken: hashRefreshToken(newRefreshToken), expiresAt: sessionExpireDate() },
    });
    if (rotated.count !== 1) {
      throw new ApiError(401, "Invalid refresh token");
    }

    const accessToken = signAccessToken(buildTokenPayload(session.user, session.id));
    return {
      user: sanitizeUser(session.user),
      tokens: { accessToken, refreshToken: newRefreshToken },
    };
  }

  static async logout(refreshToken: string) {
    await prisma.session.deleteMany({ where: { refreshToken: hashRefreshToken(refreshToken) } });
  }

  // True when the session behind an access token still exists and has not expired.
  static async isSessionActive(sessionId: string, userId: string) {
    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      select: { userId: true, expiresAt: true },
    });
    return !!session && session.userId === userId && session.expiresAt > new Date();
  }
}
