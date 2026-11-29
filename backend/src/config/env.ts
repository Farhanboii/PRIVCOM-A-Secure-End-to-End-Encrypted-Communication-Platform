import { z } from "zod";

const DEV_CLIENT_ORIGIN = "http://localhost:5173";

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    DATABASE_URL: z.string().url(),
    JWT_SECRET: z.string().min(32, "JWT_SECRET should be at least 32 characters"),
    // Comma-separated list of allowed browser origins. A wildcard is never allowed.
    CLIENT_ORIGIN: z.string().optional(),
    // How many proxies sit in front of the server. Each one adds an X-Forwarded-For entry,
    // and the client's real IP is read from just before them. Set it to 2 behind the tunnel
    // (Cloudflare connector, then the Vite preview proxy).
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(1),
  })
  .superRefine((value, ctx) => {
    if (value.NODE_ENV === "production" && !value.CLIENT_ORIGIN) {
      ctx.addIssue({ code: "custom", path: ["CLIENT_ORIGIN"], message: "CLIENT_ORIGIN is required in production" });
    }
    if (value.CLIENT_ORIGIN?.split(",").some((origin) => origin.trim() === "*")) {
      ctx.addIssue({ code: "custom", path: ["CLIENT_ORIGIN"], message: "CLIENT_ORIGIN must list explicit origins, not *" });
    }
  });

export type AppEnv = z.infer<typeof envSchema> & { CLIENT_ORIGINS: string[] };

// Exported so the deployment rules (required secrets, no wildcard origin) can be tested.
export const parseEnv = (source: NodeJS.ProcessEnv): AppEnv => {
  const parsed = envSchema.parse({
    NODE_ENV: source.NODE_ENV ?? "development",
    PORT: source.PORT,
    DATABASE_URL: source.DATABASE_URL,
    JWT_SECRET: source.JWT_SECRET,
    CLIENT_ORIGIN: source.CLIENT_ORIGIN,
    TRUST_PROXY: source.TRUST_PROXY,
  });
  return {
    ...parsed,
    CLIENT_ORIGINS: (parsed.CLIENT_ORIGIN ?? DEV_CLIENT_ORIGIN)
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
  };
};

export const env: AppEnv = parseEnv(process.env);
