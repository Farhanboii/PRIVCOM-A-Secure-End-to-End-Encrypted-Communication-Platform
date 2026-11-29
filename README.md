## PrivCom

A secure, end-to-end encrypted web platform for one-to-one messaging and audio or video calls. Messages are encrypted in the browser with the Signal protocol (X3DH and the Double Ratchet) before they leave the device. The server authenticates users, stores ciphertext and routes it. It can't read message content. Calls go peer to peer over WebRTC.

Group project for the Information Security course, FAST-NUCES Lahore. Farhan Rafiq (22L-7507) and Qasim Tahir (21L-6220). Advisor: Sara Abid Khan.

### Documentation

| Document | What it covers |
| --- | --- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Components, data flow, encryption design, data model, API and socket events |
| [docs/SECURITY_ANALYSIS.md](docs/SECURITY_ANALYSIS.md) | Threat model, findings, results, performance, lessons learned |
| [docs/SECURITY_TEST_REPORT.md](docs/SECURITY_TEST_REPORT.md) | Hands-on security tests: traffic capture, database, attacks, device switch |
| [docs/TESTING.md](docs/TESTING.md) | Automated tests mapped to the proposal, how to run them, manual checks |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Docker Compose, HTTPS with Caddy, testing across devices, configuration |
| [backend/README.md](backend/README.md) | API endpoints, socket events, security defaults |

### Repository layout

```
backend/    Node.js + Express + Prisma API and Socket.IO server
frontend/   React + TypeScript client (Vite); all encryption happens here
deploy/     Caddyfile for HTTPS
docs/       Project documentation
scripts/    Tunnel for testing across devices, security and performance scripts
docker-compose.yml, docker-compose.https.yml
```

### Run it with Docker (quickest)

Needs Docker Engine with Compose.

```bash
cp .env.example .env
```

Set `POSTGRES_PASSWORD` and `JWT_SECRET` in `.env` (for `JWT_SECRET`, use the output of `openssl rand -base64 48`). Then:

```bash
docker compose up -d --build
```

Open `http://localhost:4173`. For HTTPS, see `docs/DEPLOYMENT.md`.

### Run it for development (Linux)

Needs Node.js 20 or newer, npm and Docker (only for PostgreSQL).

1. Start PostgreSQL 17 on port 5434:

   ```bash
   docker run -d --name privcom-pg -p 127.0.0.1:5434:5432 -e POSTGRES_USER=privcom_admin -e POSTGRES_PASSWORD=CHANGE_ME -e POSTGRES_DB=privcom -v privcom-pgdata:/var/lib/postgresql/data postgres:17-alpine
   ```

   ```bash
   docker exec privcom-pg createdb -U privcom_admin privcom_test
   ```

2. Set up and start the backend:

   ```bash
   cd backend && cp .env.example .env && cp .env.test.example .env.test
   ```

   Fill in the password and a `JWT_SECRET` in both files, then:

   ```bash
   npm ci && npx prisma migrate deploy && npm run dev
   ```

   The API listens on `http://localhost:4000`. Check `http://localhost:4000/api/health`.

3. Start the frontend in a second terminal:

   ```bash
   cd frontend && npm ci && npm run dev
   ```

   Open `http://localhost:5173`. To try two users on one machine, use a second browser profile or open `http://127.0.0.1:5173` alongside `http://localhost:5173`. Each origin keeps its own keys, so they act as two devices.

### Run the tests

```bash
cd backend && npx dotenv -e .env.test -- npx prisma migrate deploy && npx dotenv -e .env.test -- vitest run --maxWorkers=1 --fileParallelism=false
```

```bash
cd frontend && npm test
```

Backend: 111 integration tests against a real PostgreSQL database. Frontend: 29 unit tests that run the real Signal library. `docs/TESTING.md` explains what each file covers.

### Test with someone on another device

```bash
./scripts/tunnel.sh
```

It builds the app, starts it and prints a temporary HTTPS address (through Cloudflare) to send to the other person. See `docs/DEPLOYMENT.md`.

### Tech stack

- Frontend: React 19, TypeScript, Vite, libsignal-protocol-typescript, IndexedDB, WebRTC, Socket.IO client
- Backend: Node.js, Express 5, TypeScript, Prisma 6, PostgreSQL 17, Socket.IO 4, JWT, bcrypt, Zod, Helmet, express-rate-limit
- Testing: Vitest, Supertest
- Deployment: Docker Compose, Caddy (HTTPS)
