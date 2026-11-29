import request from "supertest";
import { prisma } from "../src/config/prisma";
import { registerUser } from "./helpers/auth";
import { resetDatabaseState, shutdownTestResources, testApp } from "./setup/testApp";

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

const sampleBundle = (count: number, identityKeyPublic = "identity-public-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa") => ({
  registrationId: 7,
  identityKeyPublic,
  signedPreKeyPublic: "signed-pre-key-aaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  signedPreKeySignature: "signed-pre-key-sig-aaaaaaaaaaaaaaaaaaaaaaaaaa",
  signedPreKeyId: 1,
  oneTimePreKeys: Array.from({ length: count }, (_, i) => ({
    keyId: i + 1,
    publicKey: `otk-${i + 1}-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`,
  })),
});

describe("Security regressions", () => {
  beforeEach(async () => {
    await resetDatabaseState();
  });

  afterAll(async () => {
    await shutdownTestResources();
  });

  describe("sessions", () => {
    it("stores refresh tokens only as hashes", async () => {
      const { tokens } = await registerUser();
      const raw = await prisma.session.findUnique({ where: { refreshToken: tokens.refreshToken } });
      expect(raw).toBeNull();
      expect(await prisma.session.count()).toBe(1);
    });

    it("logout ends the session for both the refresh and the access token", async () => {
      const { tokens } = await registerUser();
      await request(testApp).get("/api/auth/me").set(auth(tokens.accessToken)).expect(200);

      await request(testApp).post("/api/auth/logout").send({ refreshToken: tokens.refreshToken }).expect(204);

      await request(testApp).get("/api/auth/me").set(auth(tokens.accessToken)).expect(401);
      await request(testApp).post("/api/auth/refresh").send({ refreshToken: tokens.refreshToken }).expect(401);
    });

    it("rejects a refresh token once it has been rotated", async () => {
      const { tokens } = await registerUser();
      await request(testApp).post("/api/auth/refresh").send({ refreshToken: tokens.refreshToken }).expect(200);
      await request(testApp).post("/api/auth/refresh").send({ refreshToken: tokens.refreshToken }).expect(401);
    });

    it("blocks repeated failed logins for one account", async () => {
      await registerUser({ email: "target@example.com", username: "target" });
      const statuses: number[] = [];
      for (let i = 0; i < 6; i += 1) {
        const res = await request(testApp)
          .post("/api/auth/login")
          .send({ email: "target@example.com", password: `wrong-${i}` });
        statuses.push(res.status);
      }
      expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
      expect(statuses[5]).toBe(429);
    });
  });

  describe("error handling", () => {
    it("answers malformed JSON with 400 and no parser details", async () => {
      const res = await request(testApp)
        .post("/api/auth/login")
        .set("Content-Type", "application/json")
        .send("{bad json")
        .expect(400);
      expect(res.body).toEqual({ message: "Malformed request body" });
    });

    it("returns only field paths and messages for validation errors", async () => {
      const res = await request(testApp).post("/api/auth/login").send({ email: "not-an-email" }).expect(422);
      expect(res.body.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: "email", message: expect.any(String) })]),
      );
    });
  });

  describe("keys", () => {
    it("never hands the same one-time pre-key to two concurrent requests", async () => {
      const owner = await registerUser({ email: "owner@example.com", username: "owner" });
      const requester = await registerUser({ email: "req@example.com", username: "requester" });
      await request(testApp).post("/api/keys/register").set(auth(owner.tokens.accessToken)).send(sampleBundle(10)).expect(201);

      const responses = await Promise.all(
        Array.from({ length: 10 }, () =>
          request(testApp).get(`/api/keys/bundle/${owner.user.id}`).set(auth(requester.tokens.accessToken)),
        ),
      );
      const keyIds = responses.map((res) => res.body.oneTimePreKey?.keyId);
      expect(new Set(keyIds).size).toBe(10);
    });

    it("rate limits bundle fetches so one user cannot drain another's pre-keys", async () => {
      const owner = await registerUser({ email: "owner2@example.com", username: "owner2" });
      const requester = await registerUser({ email: "req2@example.com", username: "requester2" });
      await request(testApp).post("/api/keys/register").set(auth(owner.tokens.accessToken)).send(sampleBundle(50)).expect(201);

      const statuses: number[] = [];
      for (let i = 0; i < 31; i += 1) {
        const res = await request(testApp).get(`/api/keys/bundle/${owner.user.id}`).set(auth(requester.tokens.accessToken));
        statuses.push(res.status);
      }
      expect(statuses.filter((s) => s === 200)).toHaveLength(30);
      expect(statuses[30]).toBe(429);
    });

    it("keeps the account identity key in sync with the uploaded bundle", async () => {
      const owner = await registerUser();
      const newIdentity = "rotated-identity-key-bbbbbbbbbbbbbbbbbbbbbbbb";
      await request(testApp)
        .post("/api/keys/register")
        .set(auth(owner.tokens.accessToken))
        .send(sampleBundle(1, newIdentity))
        .expect(201);
      const user = await prisma.user.findUnique({ where: { id: owner.user.id } });
      expect(user?.identityKeyPublic).toBe(newIdentity);
    });

    it("reports key status and accepts extra one-time pre-keys", async () => {
      const owner = await registerUser();
      const before = await request(testApp).get("/api/keys/status").set(auth(owner.tokens.accessToken)).expect(200);
      expect(before.body).toEqual({ hasBundle: false });

      await request(testApp).post("/api/keys/register").set(auth(owner.tokens.accessToken)).send(sampleBundle(2)).expect(201);
      await request(testApp)
        .post("/api/keys/prekeys")
        .set(auth(owner.tokens.accessToken))
        .send({ oneTimePreKeys: [{ keyId: 3, publicKey: "otk-3-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }] })
        .expect(201);

      const after = await request(testApp).get("/api/keys/status").set(auth(owner.tokens.accessToken)).expect(200);
      expect(after.body).toMatchObject({ hasBundle: true, remainingOneTimePreKeys: 3, maxOneTimePreKeyId: 3 });
    });
  });

  describe("messages", () => {
    it("lets only the recipient acknowledge a message", async () => {
      const sender = await registerUser({ email: "s@example.com", username: "sender1" });
      const recipient = await registerUser({ email: "r@example.com", username: "recipient1" });
      const sent = await request(testApp)
        .post("/api/messages")
        .set(auth(sender.tokens.accessToken))
        .send({ recipientId: recipient.user.id, ciphertext: "ct", messageType: "TEXT" })
        .expect(201);

      await request(testApp).post(`/api/messages/${sent.body.id}/ack`).set(auth(sender.tokens.accessToken)).send({ status: "read" }).expect(403);
      await request(testApp).post(`/api/messages/${sent.body.id}/ack`).set(auth(recipient.tokens.accessToken)).send({ status: "read" }).expect(200);
    });

    it("refuses attachment decryption keys", async () => {
      const sender = await registerUser({ email: "s2@example.com", username: "sender2" });
      const recipient = await registerUser({ email: "r2@example.com", username: "recipient2" });
      const res = await request(testApp)
        .post("/api/messages")
        .set(auth(sender.tokens.accessToken))
        .send({
          recipientId: recipient.user.id,
          ciphertext: "ct",
          messageType: "ATTACHMENT",
          attachment: {
            mediaType: "image/png",
            storageUrl: "https://files.example/a",
            encryptionKey: "SECRET-FILE-KEY-0123456789",
            encryptionNonce: "nonce-0123456789abcd",
            sizeBytes: 10,
          },
        })
        .expect(201);
      expect(res.body.attachment).not.toHaveProperty("encryptionKey");
    });
  });

  describe("calls", () => {
    const startCall = async () => {
      const caller = await registerUser({ email: "caller@example.com", username: "caller" });
      const callee = await registerUser({ email: "callee@example.com", username: "callee" });
      const outsider = await registerUser({ email: "outsider@example.com", username: "outsider" });
      const call = await request(testApp)
        .post("/api/calls/start")
        .set(auth(caller.tokens.accessToken))
        .send({ recipientId: callee.user.id, offerSdp: "v=0 fake offer sdp" })
        .expect(201);
      return { caller, callee, outsider, callId: call.body.id as string };
    };

    const setStatus = (token: string, callId: string, body: object) =>
      request(testApp).post(`/api/calls/${callId}/status`).set(auth(token)).send(body);

    it("blocks people outside the call", async () => {
      const { outsider, callId } = await startCall();
      await setStatus(outsider.tokens.accessToken, callId, { status: "ENDED" }).expect(403);
      const history = await request(testApp).get("/api/calls/history").set(auth(outsider.tokens.accessToken)).expect(200);
      expect(history.body).toHaveLength(0);
    });

    it("lets only the callee answer", async () => {
      const { caller, callee, callId } = await startCall();
      await setStatus(caller.tokens.accessToken, callId, { status: "ACTIVE", answerSdp: "v=0 fake answer" }).expect(403);
      await setStatus(callee.tokens.accessToken, callId, { status: "ACTIVE", answerSdp: "v=0 fake answer" }).expect(200);
    });

    it("does not reopen a finished call", async () => {
      const { caller, callee, callId } = await startCall();
      await setStatus(caller.tokens.accessToken, callId, { status: "ENDED" }).expect(200);
      await setStatus(callee.tokens.accessToken, callId, { status: "ACTIVE", answerSdp: "v=0 fake answer" }).expect(409);
    });
  });
});
