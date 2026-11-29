import request from "supertest";
import type { MessageType } from "@prisma/client";
import { testApp } from "../setup/testApp";

export const registerUser = async (overrides: Partial<Record<string, unknown>> = {}) => {
  const randomSuffix = Math.random().toString(36).slice(2, 10);
  const basePayload = {
    email: `user${Date.now()}@example.com`,
    username: `user${Math.random().toString(36).slice(2, 8)}`,
    password: "Str0ng!Password",
    displayName: "Test User",
    identityKeyPublic: `identity-key-${randomSuffix}-aaaaaaaaaaaaaaaaaaaaaaaaaaaa`,
  };

  const payload = { ...basePayload, ...overrides };

  const res = await request(testApp).post("/api/auth/register").send(payload).expect(201);
  return res.body as {
    user: { id: string };
    tokens: { accessToken: string; refreshToken: string };
  };
};

export const sendAuthenticatedRequest = (token: string) => {
  return request(testApp).set("Authorization", `Bearer ${token}`);
};

export const createMessagePayload = (recipientId: string, overrides?: Partial<Record<string, unknown>>) => {
  const payload = {
    recipientId,
    ciphertext: "ciphertext",
    messageType: "TEXT" as MessageType,
    ratchetHeader: { counter: 1 },
    metadata: { device: "browser" },
    ...overrides,
  };

  return payload;
};
