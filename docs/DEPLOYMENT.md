## Deployment Guide

### Prerequisites

- Docker Engine + Docker Compose
- (Optional) Node.js 20+ and npm for local development

### Running Locally with Docker Compose

1. Create the secrets file. Compose refuses to start without it.

   ```bash
   cp .env.example .env
   ```

   Then set `POSTGRES_PASSWORD` to a long random string and `JWT_SECRET` to at least 32 random characters, for example the output of `openssl rand -base64 48`. Never commit `.env`.

2. Build and start:

   ```bash
   docker compose up -d --build
   ```

   The backend applies any pending database migrations each time it starts, so a fresh database is ready without extra steps.

3. Open `http://localhost:4173`.

Services:

- `postgres`: PostgreSQL 17. Not published to the host. Only the backend can reach it.
- `backend`: PrivCom API + Socket.IO on `http://localhost:4000`. Health check at `/api/health`, which reports an error if the database is down or not migrated.
- `frontend`: the Vite build served by `serve` on `http://localhost:4173`.

Both containers run as the unprivileged `node` user.

### Running with HTTPS

`docker-compose.https.yml` adds Caddy in front of the app. Caddy terminates HTTPS and gets its certificate automatically:

1. Set `DOMAIN` in `.env`.
   - A public domain whose DNS points at this machine: also set `BIND_ADDRESS=0.0.0.0` and open ports 80 and 443. Caddy gets a Let's Encrypt certificate.
   - `localhost` (the default): Caddy uses its own local certificate authority. The browser warns until you trust it.
2. Start both files together:

   ```bash
   docker compose -f docker-compose.yml -f docker-compose.https.yml up -d --build
   ```

3. Open `https://DOMAIN`.

With this file, the page, `/api` and `/socket.io` are all served from `https://DOMAIN` (`deploy/Caddyfile`). The frontend is built with relative API and socket URLs, `CLIENT_ORIGIN` becomes `https://DOMAIN`, and the backend and frontend ports are no longer published, so Caddy is the only way in. Caddy also adds `Strict-Transport-Security` and removes the `Server` header. HTTPS is also what lets browsers use the camera and microphone on another device.

### Testing with someone on another device

`scripts/tunnel.sh` makes the app reachable from any device, on any network, through a temporary Cloudflare address. It needs `cloudflared`, the `privcom-pg` database container, and free ports 4000 and 4173. Stop the backend dev server first.

```bash
./scripts/tunnel.sh
```

The script builds the frontend, opens the tunnel, starts the backend and a preview server, then prints an address like `https://random-words.trycloudflare.com`. Send that address to the other person. Press Ctrl+C to stop everything.

```
Browser --https--> Cloudflare --> cloudflared --> Vite preview :4173 --> backend :4000
```

How it works:

- The browser loads the page and calls `/api` and `/socket.io` on the same address. The preview server forwards those to the backend (`frontend/vite.config.ts`), so nothing points at `localhost:4000`, which would mean the other person's own machine.
- The address is HTTPS, so browsers allow the camera and microphone.
- The address changes on every run. The script passes it to the backend as an extra `CLIENT_ORIGIN` for that run only, and doesn't write it to `.env`.
- `TRUST_PROXY=2` tells the backend there are two proxies (cloudflared, then the preview server), so rate limits apply to each person's real IP. A client can't fake its IP with its own `X-Forwarded-For` header, because only the last two entries are trusted.

Limits:

- Anyone who has the address can open the app and create an account while the script runs.
- Only the page and call setup go through the tunnel. Audio and video go straight between the two devices. Only a public STUN server is configured, so a call can connect and then carry no media when one side is on mobile data or a strict network. That case needs a TURN server.
- The preview server serves the last build. Run the script again after changing frontend code.

### Configuration

All settings live in `.env` (see `.env.example`):

| Variable | Purpose |
| --- | --- |
| `POSTGRES_PASSWORD` | Database password. Required. |
| `JWT_SECRET` | Signs access tokens. Required, at least 32 characters. |
| `CLIENT_ORIGIN` | Origins allowed to call the API, comma-separated. Defaults to `http://localhost:4173`. `*` is refused. |
| `PUBLIC_API_URL`, `PUBLIC_SOCKET_URL` | Backend addresses the browser uses. Built into the frontend image, so rebuild after changing them. |
| `TRUST_PROXY` | Number of proxies in front of the backend, used to find each client's real IP for rate limits. Defaults to `1`. Set it to match your setup. Too high lets clients fake their IP. |
| `DOMAIN` | Only with `docker-compose.https.yml`: the domain Caddy serves and gets a certificate for. Defaults to `localhost`. |
| `BIND_ADDRESS` | Host address the ports are published on. Defaults to `127.0.0.1` (this machine only). Use `0.0.0.0` to expose them to the network. |

### Production Notes

- Serve everything over HTTPS with `docker-compose.https.yml` (see "Running with HTTPS"). Browsers only allow microphone and camera access on HTTPS pages.
- Calls between different networks may need a TURN server. Only a public STUN server is configured now.
- Point `DATABASE_URL` at a managed PostgreSQL instance, or keep the `pgdata` volume backed up.
- Rotate `JWT_SECRET` from time to time. Rotating it signs everyone out.
- To deploy without Docker: `npx prisma migrate deploy`, then `npm run build && npm run start` for the backend, and `npm run build` plus any static file server for the frontend.

### Security Hardening

- Helmet headers, a global rate limit, and stricter limits on login, sign-up and key bundle requests (see `backend/README.md`).
- The Socket.IO handshake requires a live session's access token. Tokens in URLs are refused.
- Run `npm audit` in `backend/` and `frontend/` before each release. As of 2026-11-29 the frontend reports none. The backend reports four, all inside the Prisma CLI's config loader (`prisma`, `@prisma/config`, `deepmerge-ts`, `effect`). The CLI only runs `prisma migrate deploy` at container start and reads local files, so no request reaches that code. No Prisma release fixes them yet (7.x still ships an affected `effect`), so they are accepted for now.
- To run behind a proxy, keep `trust proxy` enabled (already set) and configure the proxy to forward `X-Forwarded-*` headers.
