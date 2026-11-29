import request from "supertest";
import { prisma } from "../src/config/prisma";
import { registerUser } from "./helpers/auth";
import { resetDatabaseState, shutdownTestResources, testApp } from "./setup/testApp";

// Proposal, phase 7: "test ... invalid payloads". Every route validates its input
// with Zod before doing anything, answers 422 with only field paths and messages,
// and never fails with a 500.

const ID = "cjld2cjxh0000qzrmn831i7rn";
const KEY = "BXexamplepublickeyexamplepublickeyexample1234";

const validRegistration = {
  email: "new@example.com",
  username: "newuser",
  password: "Str0ng!Password",
  identityKeyPublic: "identity-key-new-aaaaaaaaaaaaaaaaaaaaaaaaaaaa",
};

const validBundle = {
  registrationId: 1234,
  identityKeyPublic: KEY,
  signedPreKeyPublic: KEY,
  signedPreKeySignature: KEY,
  signedPreKeyId: 1,
  oneTimePreKeys: [{ keyId: 1, publicKey: KEY }],
};

type Case = [description: string, method: "get" | "post", path: string, body?: unknown];

// Paths containing PEER are filled in with a real user's id.
const cases: Case[] = [
  ["register: email is not an email", "post", "/api/auth/register", { ...validRegistration, email: "not-an-email" }],
  ["register: password too short", "post", "/api/auth/register", { ...validRegistration, password: "Sh0rt!" }],
  ["register: password without a symbol", "post", "/api/auth/register", { ...validRegistration, password: "Abcdefghijk1" }],
  ["register: password without a number", "post", "/api/auth/register", { ...validRegistration, password: "Abcdefghijk!" }],
  ["register: username too long", "post", "/api/auth/register", { ...validRegistration, username: "u".repeat(33) }],
  ["register: identity key missing", "post", "/api/auth/register", { ...validRegistration, identityKeyPublic: undefined }],
  ["login: password missing", "post", "/api/auth/login", { email: "a@example.com" }],
  ["login: email is a number", "post", "/api/auth/login", { email: 12345, password: "x" }],
  ["login: email is an object (NoSQL-style injection)", "post", "/api/auth/login", { email: { $ne: null }, password: "x" }],
  ["refresh: token too short", "post", "/api/auth/refresh", { refreshToken: "short" }],
  ["messages: recipient is not an id", "post", "/api/messages", { recipientId: "1 OR 1=1", ciphertext: "c" }],
  ["messages: empty ciphertext", "post", "/api/messages", { recipientId: "PEER", ciphertext: "" }],
  ["messages: ciphertext over 64 KiB", "post", "/api/messages", { recipientId: "PEER", ciphertext: "x".repeat(65537) }],
  ["messages: unknown message type", "post", "/api/messages", { recipientId: "PEER", ciphertext: "c", messageType: "EXEC" }],
  ["messages: metadata is not an object", "post", "/api/messages", { recipientId: "PEER", ciphertext: "c", metadata: "text" }],
  ["messages: negative attachment size", "post", "/api/messages", {
    recipientId: "PEER",
    ciphertext: "c",
    attachment: { mediaType: "image/png", storageUrl: "https://files.example/a", encryptionNonce: "n".repeat(16), sizeBytes: -1 },
  }],
  ["messages: conversation id is not an id", "get", "/api/messages/conversation/1%27%20OR%20%271%27=%271"],
  ["messages: conversation limit 0", "get", "/api/messages/conversation/PEER?limit=0"],
  ["messages: conversation limit 1000", "get", "/api/messages/conversation/PEER?limit=1000"],
  ["messages: unknown receipt status", "post", `/api/messages/${ID}/ack`, { status: "seen" }],
  ["messages: receipt for a non-id", "post", "/api/messages/abc/ack", { status: "read" }],
  ["calls: offer too short", "post", "/api/calls/start", { recipientId: "PEER", offerSdp: "x" }],
  ["calls: offer over 20000 characters", "post", "/api/calls/start", { recipientId: "PEER", offerSdp: "x".repeat(20001) }],
  ["calls: unknown status", "post", `/api/calls/${ID}/status`, { status: "PAUSED" }],
  ["calls: status INITIATED cannot be set by clients", "post", `/api/calls/${ID}/status`, { status: "INITIATED" }],
  ["keys: no one-time pre-keys", "post", "/api/keys/register", { ...validBundle, oneTimePreKeys: [] }],
  ["keys: more than 100 one-time pre-keys", "post", "/api/keys/register", {
    ...validBundle,
    oneTimePreKeys: Array.from({ length: 101 }, (_, i) => ({ keyId: i, publicKey: KEY })),
  }],
  ["keys: negative registration id", "post", "/api/keys/register", { ...validBundle, registrationId: -1 }],
  ["keys: oversized public key", "post", "/api/keys/register", { ...validBundle, identityKeyPublic: "k".repeat(257) }],
  ["keys: bundle for a non-id", "get", "/api/keys/bundle/not-an-id"],
  ["users: search term is not an email", "get", "/api/users/search?email=not-an-email"],
  ["users: SQL in the search term", "get", "/api/users/search?email=' OR '1'='1"],
];

describe("Invalid payloads", () => {
  let token: string;
  let peerId: string;

  beforeEach(async () => {
    await resetDatabaseState();
    token = (await registerUser({ email: "alice@example.com", username: "alice" })).tokens.accessToken;
    peerId = (await registerUser({ email: "bob@example.com", username: "bob" })).user.id;
  });

  afterAll(async () => {
    await shutdownTestResources();
  });

  it.each(cases)("%s -> 422", async (_description, method, path, body) => {
    const fill = (value: unknown) => JSON.parse(JSON.stringify(value ?? {}).replaceAll("PEER", peerId));
    const res = await request(testApp)
      [method](path.replace("PEER", peerId))
      .set("Authorization", `Bearer ${token}`)
      .send(fill(body));

    expect(res.status).toBe(422);
    expect(res.body.message).toBe("Validation error");
    // Only field paths and messages: no stack, no Zod internals, no echo of the input.
    expect(Object.keys(res.body).sort()).toEqual(["details", "message"]);
    for (const detail of res.body.details) {
      expect(Object.keys(detail).sort()).toEqual(["message", "path"]);
    }
  });

  it("answers ACTIVE without an answer with 400", async () => {
    await request(testApp)
      .post(`/api/calls/${ID}/status`)
      .set("Authorization", `Bearer ${token}`)
      .send({ status: "ACTIVE" })
      .expect(400);
  });

  it("refuses request bodies over 1 MB", async () => {
    const res = await request(testApp)
      .post("/api/messages")
      .set("Authorization", `Bearer ${token}`)
      .send({ recipientId: peerId, ciphertext: "x".repeat(1_100_000) });
    expect(res.status).toBe(413);
    expect(res.body).toEqual({ message: "Request body too large" });
  });

  it("ignores fields the client is not allowed to set (mass assignment)", async () => {
    const res = await request(testApp)
      .post("/api/auth/register")
      .send({ ...validRegistration, isVerified: true, id: ID, passwordHash: "chosen-by-attacker" })
      .expect(201);
    const stored = await prisma.user.findUnique({ where: { email: validRegistration.email } });
    expect(stored?.isVerified).toBe(false);
    expect(stored?.id).not.toBe(ID);
    expect(stored?.id).toBe(res.body.user.id);
    expect(stored?.passwordHash).not.toBe("chosen-by-attacker");
  });

  it("is not affected by prototype pollution attempts", async () => {
    await request(testApp)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send('{"email":"a@example.com","password":"x","__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
