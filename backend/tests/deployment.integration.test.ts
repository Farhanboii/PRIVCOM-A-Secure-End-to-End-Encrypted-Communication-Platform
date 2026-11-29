import http from "node:http";
import request from "supertest";
import { parseEnv } from "../src/config/env";
import { startRealtimeServer } from "./helpers/realtime";
import { shutdownTestResources, testApp } from "./setup/testApp";

// Proposal, phase 7: "review deployment security". Checks the settings a
// deployment depends on: security headers, CORS limited to trusted origins,
// required secrets, the health check, rate limit headers and error responses.

const ALLOWED_ORIGIN = "http://localhost:5173";
const EVIL_ORIGIN = "https://evil.example";

const baseEnv = {
  NODE_ENV: "production",
  DATABASE_URL: "postgres://user:pass@db:5432/privcom",
  JWT_SECRET: "s".repeat(48),
  CLIENT_ORIGIN: "https://privcom.example",
};

// A raw HTTP GET that can set the Origin header.
const getWithOrigin = (url: string, origin: string) =>
  new Promise<http.IncomingMessage>((resolve, reject) => {
    http.get(url, { headers: { Origin: origin } }, (res) => {
      res.resume();
      resolve(res);
    }).on("error", reject);
  });

describe("Deployment security", () => {
  afterAll(async () => {
    await shutdownTestResources();
  });

  it("sends security headers and hides the framework", async () => {
    const res = await request(testApp).get("/api/health").expect(200);
    expect(res.headers["x-powered-by"]).toBeUndefined();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(res.headers["strict-transport-security"]).toMatch(/max-age=\d+/);
    expect(res.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.headers["cross-origin-opener-policy"]).toBe("same-origin");
  });

  it("allows cross-origin requests only from the configured origins", async () => {
    const allowed = await request(testApp).get("/api/health").set("Origin", ALLOWED_ORIGIN);
    expect(allowed.headers["access-control-allow-origin"]).toBe(ALLOWED_ORIGIN);

    const refused = await request(testApp).get("/api/health").set("Origin", EVIL_ORIGIN);
    expect(refused.headers["access-control-allow-origin"]).toBeUndefined();

    const preflight = await request(testApp)
      .options("/api/messages")
      .set("Origin", EVIL_ORIGIN)
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "authorization,content-type");
    expect(preflight.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("applies the same origin rule to Socket.IO", async () => {
    const rt = await startRealtimeServer();
    try {
      const handshake = `${rt.url}/socket.io/?EIO=4&transport=polling`;
      expect((await getWithOrigin(handshake, ALLOWED_ORIGIN)).headers["access-control-allow-origin"]).toBe(ALLOWED_ORIGIN);
      expect((await getWithOrigin(handshake, EVIL_ORIGIN)).headers["access-control-allow-origin"]).toBeUndefined();
    } finally {
      await rt.stop();
    }
  });

  it("reports health, including the database", async () => {
    const res = await request(testApp).get("/api/health").expect(200);
    expect(res.body).toEqual({ status: "ok", database: "connected" });
  });

  it("sends rate limit headers", async () => {
    const res = await request(testApp).get("/api/health");
    expect(res.headers["ratelimit-limit"]).toBe("300");
    expect(Number(res.headers["ratelimit-remaining"])).toBeLessThan(300);
  });

  it("answers unknown routes with a short JSON 404", async () => {
    const res = await request(testApp).get("/api/admin").expect(404);
    expect(res.body).toEqual({ message: "Route GET /api/admin not found" });
  });

  describe("configuration rules", () => {
    it("accepts a complete production configuration", () => {
      const env = parseEnv({ ...baseEnv, CLIENT_ORIGIN: " https://a.example , https://b.example " });
      expect(env.CLIENT_ORIGINS).toEqual(["https://a.example", "https://b.example"]);
      expect(env.TRUST_PROXY).toBe(1);
    });

    it.each([
      ["production without CLIENT_ORIGIN", { ...baseEnv, CLIENT_ORIGIN: undefined }],
      ["a wildcard origin", { ...baseEnv, CLIENT_ORIGIN: "*" }],
      ["a wildcard hidden in a list", { ...baseEnv, CLIENT_ORIGIN: "https://a.example, *" }],
      ["a JWT secret under 32 characters", { ...baseEnv, JWT_SECRET: "s".repeat(31) }],
      ["no JWT secret", { ...baseEnv, JWT_SECRET: undefined }],
      ["no database URL", { ...baseEnv, DATABASE_URL: undefined }],
      ["an unknown NODE_ENV", { ...baseEnv, NODE_ENV: "staging" }],
      ["an implausible proxy count", { ...baseEnv, TRUST_PROXY: "9" }],
    ])("refuses to start with %s", (_description, source) => {
      expect(() => parseEnv(source)).toThrow();
    });
  });
});
