import jwt from "jsonwebtoken";
import request from "supertest";
import { env } from "../src/config/env";
import { prisma } from "../src/config/prisma";
import { registerUser } from "./helpers/auth";
import { resetDatabaseState, shutdownTestResources, testApp } from "./setup/testApp";

// Proposal, phase 7: "test unauthorized access". Every protected route needs a
// valid access token from a live session, and users can only reach their own
// conversations, calls and keys.

const ID = "cjld2cjxh0000qzrmn831i7rn";
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

const protectedRoutes: [method: "get" | "post", path: string][] = [
  ["get", "/api/auth/me"],
  ["get", "/api/users/search?email=someone@example.com"],
  ["post", "/api/keys/register"],
  ["post", "/api/keys/prekeys"],
  ["get", "/api/keys/status"],
  ["get", `/api/keys/bundle/${ID}`],
  ["get", `/api/keys/identity/${ID}`],
  ["post", "/api/messages/resend-requests"],
  ["post", "/api/messages"],
  ["get", "/api/messages/recent"],
  ["get", `/api/messages/conversation/${ID}`],
  ["post", `/api/messages/${ID}/ack`],
  ["post", "/api/calls/start"],
  ["get", "/api/calls/history"],
  ["post", `/api/calls/${ID}/status`],
];

// Builds a JWT by hand, so the header and signature can be anything.
const rawToken = (header: object, payload: object, signature = "") => {
  const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString("base64url");
  return `${encode(header)}.${encode(payload)}.${signature}`;
};

describe("Unauthorized access", () => {
  beforeEach(async () => {
    await resetDatabaseState();
  });

  afterAll(async () => {
    await shutdownTestResources();
  });

  it.each(protectedRoutes)("%s %s refuses requests without a token", async (method, path) => {
    const res = await request(testApp)[method](path).send({});
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ message: "Missing or invalid Authorization header" });
  });

  it("refuses forged, tampered and expired tokens", async () => {
    const alice = await registerUser({ email: "alice@example.com", username: "alice" });
    const bob = await registerUser({ email: "bob@example.com", username: "bob" });
    const valid = alice.tokens.accessToken;
    const claims = jwt.decode(valid) as Record<string, unknown>;
    const [header, , signature] = valid.split(".");
    const now = Math.floor(Date.now() / 1000);

    const attempts: Record<string, string> = {
      "no signature (alg none)": rawToken({ alg: "none", typ: "JWT" }, claims),
      "signed with another secret": jwt.sign(claims, "a-completely-different-secret-of-enough-length"),
      "payload edited to another user": `${header}.${Buffer.from(JSON.stringify({ ...claims, sub: bob.user.id })).toString("base64url")}.${signature}`,
      "expired": jwt.sign({ ...claims, iat: now - 3600, exp: now - 60 }, env.JWT_SECRET),
      "a different algorithm (HS512)": jwt.sign(claims, env.JWT_SECRET, { algorithm: "HS512" }),
      "no session id": jwt.sign({ sub: alice.user.id, email: "alice@example.com", username: "alice" }, env.JWT_SECRET),
      "a session that does not exist": jwt.sign({ ...claims, sid: ID, exp: now + 600 }, env.JWT_SECRET),
      "the refresh token instead": alice.tokens.refreshToken,
      "garbage": "not.a.jwt",
    };

    for (const [description, token] of Object.entries(attempts)) {
      const res = await request(testApp).get("/api/auth/me").set(bearer(token));
      expect({ description, status: res.status }).toEqual({ description, status: 401 });
    }

    // Wrong scheme, and the token itself without "Bearer".
    await request(testApp).get("/api/auth/me").set("Authorization", `Token ${valid}`).expect(401);
    await request(testApp).get("/api/auth/me").set("Authorization", valid).expect(401);

    // The genuine token still works.
    await request(testApp).get("/api/auth/me").set(bearer(valid)).expect(200);
  });

  it("keeps a conversation private to its two participants", async () => {
    const alice = await registerUser({ email: "alice@example.com", username: "alice" });
    const bob = await registerUser({ email: "bob@example.com", username: "bob" });
    const eve = await registerUser({ email: "eve@example.com", username: "eve" });
    const sent = await request(testApp)
      .post("/api/messages")
      .set(bearer(alice.tokens.accessToken))
      .send({ recipientId: bob.user.id, ciphertext: "ciphertext for bob" })
      .expect(201);

    // Eve asks for her "conversation" with Alice and with Bob: neither contains the Alice-Bob message.
    for (const peer of [alice, bob]) {
      const res = await request(testApp)
        .get(`/api/messages/conversation/${peer.user.id}`)
        .set(bearer(eve.tokens.accessToken))
        .expect(200);
      expect(res.body).toEqual([]);
    }
    const recent = await request(testApp).get("/api/messages/recent").set(bearer(eve.tokens.accessToken)).expect(200);
    expect(recent.body).toEqual([]);

    // Only Bob, the recipient, can mark it delivered or read. Eve gets 404, so she
    // cannot even learn that the message exists. The sender gets 403.
    await request(testApp)
      .post(`/api/messages/${sent.body.id}/ack`)
      .set(bearer(eve.tokens.accessToken))
      .send({ status: "read" })
      .expect(404);
    await request(testApp)
      .post(`/api/messages/${sent.body.id}/ack`)
      .set(bearer(alice.tokens.accessToken))
      .send({ status: "read" })
      .expect(403);
    const stored = await prisma.message.findUnique({ where: { id: sent.body.id } });
    expect(stored?.readAt).toBeNull();
  });

  it("keeps call records private to the two participants", async () => {
    const alice = await registerUser({ email: "alice@example.com", username: "alice" });
    const bob = await registerUser({ email: "bob@example.com", username: "bob" });
    const eve = await registerUser({ email: "eve@example.com", username: "eve" });
    const call = await request(testApp)
      .post("/api/calls/start")
      .set(bearer(alice.tokens.accessToken))
      .send({ recipientId: bob.user.id, offerSdp: "v=0 offer sdp for the test" })
      .expect(201);

    const history = await request(testApp).get("/api/calls/history").set(bearer(eve.tokens.accessToken)).expect(200);
    expect(history.body).toEqual([]);

    for (const status of ["ACTIVE", "ENDED", "FAILED"]) {
      await request(testApp)
        .post(`/api/calls/${call.body.id}/status`)
        .set(bearer(eve.tokens.accessToken))
        .send({ status, answerSdp: "v=0 answer sdp for the test" })
        .expect(403);
    }
    // The caller cannot answer their own call either.
    await request(testApp)
      .post(`/api/calls/${call.body.id}/status`)
      .set(bearer(alice.tokens.accessToken))
      .send({ status: "ACTIVE", answerSdp: "v=0 answer sdp for the test" })
      .expect(403);
    expect((await prisma.callSession.findUnique({ where: { id: call.body.id } }))?.status).toBe("INITIATED");
  });

  it("shows only public profile fields to other users", async () => {
    const alice = await registerUser({ email: "alice@example.com", username: "alice" });
    await registerUser({ email: "bob@example.com", username: "bob" });
    const res = await request(testApp)
      .get("/api/users/search?email=bob@example.com")
      .set(bearer(alice.tokens.accessToken))
      .expect(200);
    expect(Object.keys(res.body).sort()).toEqual(["avatarUrl", "displayName", "email", "id", "username"]);
  });

  it("stores passwords only as bcrypt hashes and never returns them", async () => {
    const res = await request(testApp)
      .post("/api/auth/register")
      .send({
        email: "carol@example.com",
        username: "carol",
        password: "Str0ng!Password",
        identityKeyPublic: "identity-key-carol-aaaaaaaaaaaaaaaaaaaaaaaaaa",
      })
      .expect(201);
    expect(JSON.stringify(res.body)).not.toContain("Str0ng!Password");
    expect(res.body.user.passwordHash).toBeUndefined();

    const stored = await prisma.user.findUnique({ where: { email: "carol@example.com" } });
    expect(stored?.passwordHash).toMatch(/^\$2[aby]\$\d{2}\$/);
    expect(stored?.passwordHash).not.toContain("Str0ng!Password");

    const me = await request(testApp).get("/api/auth/me").set(bearer(res.body.tokens.accessToken)).expect(200);
    expect(JSON.stringify(me.body)).not.toContain("passwordHash");
  });
});
