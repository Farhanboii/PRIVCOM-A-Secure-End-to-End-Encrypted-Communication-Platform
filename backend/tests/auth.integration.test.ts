import request from "supertest";
import { prisma } from "../src/config/prisma";
import { resetDatabaseState, shutdownTestResources, testApp } from "./setup/testApp";

const registerPayload = {
  email: "alice@example.com",
  username: "alice",
  password: "S3cure!Password",
  displayName: "Alice",
  identityKeyPublic: "identity-key-alice-123456789012345678901234567890",
};

describe("Auth integration", () => {
  beforeEach(async () => {
    await resetDatabaseState();
  });

  afterAll(async () => {
    await shutdownTestResources();
  });

  it("registers a new user and returns tokens", async () => {
    const res = await request(testApp).post("/api/auth/register").send(registerPayload).expect(201);

    expect(res.body.user).toMatchObject({
      email: registerPayload.email,
      username: registerPayload.username,
      displayName: registerPayload.displayName,
    });

    expect(res.body.tokens.accessToken).toBeDefined();
    expect(res.body.tokens.refreshToken).toBeDefined();
  });

  it("logs in an existing user", async () => {
    await prisma.user.create({
      data: {
        email: registerPayload.email,
        username: registerPayload.username,
        passwordHash: "$2b$12$a0HU6v7y3vt1OdRa2RozteKwG312JS0kQnBcoYqeZK.IyNifDMsyi", // hash for S3cure!Password
        identityKeyPublic: registerPayload.identityKeyPublic,
      },
    });

    const res = await request(testApp)
      .post("/api/auth/login")
      .send({ email: registerPayload.email, password: registerPayload.password })
      .expect(200);

    expect(res.body.tokens.accessToken).toBeDefined();
    expect(res.body.tokens.refreshToken).toBeDefined();
  });

  it("treats emails as case-insensitive", async () => {
    const res = await request(testApp)
      .post("/api/auth/register")
      .send({ ...registerPayload, email: "  Alice@Example.COM " })
      .expect(201);
    expect(res.body.user.email).toBe("alice@example.com");

    await request(testApp)
      .post("/api/auth/login")
      .send({ email: "ALICE@example.com", password: registerPayload.password })
      .expect(200);

    await request(testApp)
      .post("/api/auth/register")
      .send({ ...registerPayload, email: "alice@EXAMPLE.com", username: "alice2" })
      .expect((response) => expect(response.status).toBeGreaterThanOrEqual(400));
  });

  it("rejects login with invalid credentials", async () => {
    await request(testApp)
      .post("/api/auth/login")
      .send({ email: registerPayload.email, password: registerPayload.password })
      .expect(401);
  });

  it("refreshes tokens", async () => {
    const registerRes = await request(testApp).post("/api/auth/register").send(registerPayload);
    const refreshToken = registerRes.body.tokens.refreshToken;

    const refreshRes = await request(testApp)
      .post("/api/auth/refresh")
      .send({ refreshToken })
      .expect(200);

    expect(refreshRes.body.tokens.accessToken).toBeDefined();
    expect(refreshRes.body.tokens.refreshToken).not.toEqual(refreshToken);
  });
});
