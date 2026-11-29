## Security test report

Date: 2026-11-29. All tests ran on one Linux machine against the local backend (`127.0.0.1:4000`) and PostgreSQL. Two throwaway accounts were used, Alice and Bob. Three browser origins (`127.0.0.1:5173`, `localhost:5173`, `127.0.0.1:4173`, and later `localhost:4173`) acted as separate devices, because each origin has its own storage and therefore its own keys.

### Summary

| Test | Result |
| --- | --- |
| Messages on the wire carry no plaintext | Passed. 0 of 6 marker phrases found in 254 decoded WebSocket frames over 243 connections |
| The database holds no plaintext | Passed. 0 rows contain a marker phrase |
| Both devices compute the same safety number | Passed |
| A contact's new device is detected and the safety number changes | Passed |
| Messages lost during a device switch are recovered | Passed, after fixing two bugs found during the test (see "Bugs found") |
| 21 hands-on attacks on the API and socket | 21 of 21 refused |
| Automated tests | Backend 111 of 111, frontend 29 of 29 |
| Dependency audit | Frontend 0 advisories. Backend 4, all in the Prisma CLI, none reachable from a request |

### 1. The server can't read messages

**Method.** A small TCP relay (`scripts/security/wirelog.mjs`) sat between the frontend server and the backend and recorded every byte in both directions, like a packet capture of an unencrypted connection. There was no HTTPS on this hop, so only the end-to-end encryption protected the messages.

`scripts/security/wiredecode.mjs` rebuilt each connection and decoded the WebSocket frames. Frames from a browser are masked with a random key (RFC 6455), so a plain text search of a capture would miss plaintext even if it were there. The decoder removes the mask first. It found the `message:encrypted` frames as readable JSON, which shows the decoding worked.

Each test message contained a marker word (`CANARY-...`) plus normal words such as "library" and "bank pin".

**Result.** None of the six search terms appears anywhere in the decoded traffic:

| Searched for | Hits |
| --- | --- |
| `CANARY` | 0 |
| `library` | 0 |
| `bank pin` | 0 |
| `see you` | 0 |
| `after-accept` | 0 |
| `final` | 0 |

The capture holds 8 `message:encrypted` frames (browser to server) and 12 `message:stored` frames (server to browser). A frame Bob's browser sent, after unmasking:

```
420["message:encrypted",{"recipientId":"cmx1ymfu2000pfa5pv9oeav0g","ciphertext":"{\"type\":3,\"body\":\"MyiSSQgBMAESIQXc/QBe4gOv9zZFKsz6DZIxS5BN82Kg3v38dgAs4ssoUxohBadl...
```

**Database.** The `Message` table for the two test accounts after the first exchange:

| Ciphertext (start) | Length | Type | Counter | Contains plaintext |
| --- | --- | --- | --- | --- |
| `{"type":3,"body":"MyjfNAgBMAESIQUuGENFt9bICJPp...` | 260 | prekey | 0 | no |
| `{"type":1,"body":"MwohBYrdWICCZo30Judgl8aQRhRd...` | 132 | whisper | 0 | no |
| `{"type":1,"body":"MwohBb5l5UIFwrXqIib30Ke3IaYg...` | 152 | whisper | 0 | no |

A search of every message's ciphertext, metadata and ratchet header for the marker returned 0 rows. The stored ratchet header holds only the ratchet public key and counters, for example `{"counter":0,"version":3,"protocol":"signal","ratchetKey":"BYrdWICC...","messageType":"whisper","previousCounter":0}`. Signal already sends these fields unencrypted inside every message, so storing them tells the server nothing new.

**What this does not cover.** On plain HTTP, the login request carries the password and every request carries the access token in clear text. End-to-end encryption protects message content, not those. That is why deployment uses HTTPS (the Cloudflare tunnel, or Caddy in `docker-compose.https.yml`).

### 2. Safety numbers

After Alice and Bob exchanged messages, both devices showed the same number:

```
19696 23092 40697 59776 61907 46699 50703 92801 12958 04427 07479 11304
```

When Bob signed in on a new device and Alice accepted the new key, her number became:

```
19696 23092 40697 59776 61907 46699 74135 37209 27337 54414 62685 32890
```

The first half is Alice's part and stays the same. The second half is Bob's part and changes with his key. A key swapped by the server or an attacker would show up the same way.

### 3. Device switch and message recovery

**The problem.** When Bob moves to a new device, Alice's browser keeps encrypting for his old one until it notices. The new device can't decrypt those messages.

**What was built.**

- Before sending, Alice's browser asks the server for Bob's current identity key (`GET /api/keys/identity/:userId`, which claims no pre-key). If it differs from the trusted key, sending stops and Alice sees the warning.
- If a message still slips through, Bob's new device asks for it again (`POST /api/messages/resend-requests`). The server tells Alice's browser, which waits until Alice has accepted the new key. It then encrypts its local copy for the new device and sends it again, linked to the original.
- The server accepts a request only if all of these hold:
  - it comes from the recipient's current device;
  - the message was sent after that device published its keys;
  - the message hasn't been resent before.

  Older history is never resent. Without that rule, someone who took over an account and got a new key approved could pull the past conversation.

**Test 1: the gap.** Bob signed in on a new device. Alice sent "CANARY-alice-gap" within 30 seconds of her last key check, so it went to the old device.

1. Bob's new device showed "[Unable to decrypt]" and asked for a resend.
2. The server accepted only the gap message, sent at 14:57:37 after Bob's new keys went up at 14:57:33. It refused the two older messages from Alice that the device also asked for.
3. Alice's browser received the request, checked Bob's key, and showed the warning with sending paused.
4. Alice accepted. The message was sent again and appeared on Bob's new device as "CANARY-alice-gap sent while Bob switched".

**Test 2: prevention.** Bob signed in on a third device. Alice's next message was stopped before anything was encrypted, and the warning appeared. After she accepted, the message reached the third device straight away.

**Test 3: old devices left signed in.** All three of Bob's devices had the chat open when Alice sent "CANARY-alice-final". Bob's first device (the one on the logged connection) asked for a resend and the server answered `{"accepted":[]}`. The database holds the final message once, with no resent copies, and it appeared once on the current device.

### 4. Attacks on the API and socket

`scripts/security/attack.mjs` ran these against the local backend, signed in as Alice.

| Area | Attack | Expected | Got |
| --- | --- | --- | --- |
| Tokens | No token | 401 | 401 |
| Tokens | `alg: none`, no signature | 401 | 401 |
| Tokens | Payload edited to Bob's id, old signature kept | 401 | 401 |
| Tokens | Signed with a guessed secret | 401 | 401 |
| Tokens | Refresh token used as an access token | 401 | 401 |
| Tokens | Old refresh token replayed after rotation | 401 | 401 |
| Tokens | Access token reused after logout | 401 | 401 |
| Tampering | Mark someone else's message as read | 404 | 404 |
| Tampering | End a call between two other users | 403 or 404 | 403 |
| Tampering | Send with `senderId`, `id` and `readAt` set to fake values | Stored as Alice, fields ignored | Stored as Alice, `readAt` null |
| Tampering | Fake a resend of someone else's message | 400 | 400 |
| Tampering | Request resends of messages not sent to you | `accepted: []` | `accepted: []` |
| Input | Ask for 100000 messages at once | 422 | 422 |
| Input | Broken JSON | 400, no parser details | 400 `{"message":"Malformed request body"}` |
| Input | 1.2 MB request body | 413 | 413 |
| Input | SQL injection in user search | 422 | 422 |
| Input | `__proto__` and `constructor` in the body | Ignored, server unaffected | Ignored, next request normal |
| Socket | Connect without a token | Refused | Refused: "Unauthorized socket handshake" |
| Socket | Token in the URL instead of the handshake | Refused | Refused |
| Brute force | 6 wrong passwords in a row | First 5 get 401, the 6th 429 | `401 401 401 401 401 429` |
| Headers | Security headers on responses | All present, no `X-Powered-By` | All present |

The brute-force test used a made-up address, so no real account was locked.

### 5. Automated tests

| Suite | Files | Tests | Result |
| --- | --- | --- | --- |
| Backend (Vitest + Supertest, real PostgreSQL) | 10 | 111 | All passed |
| Frontend (Vitest, real Signal library) | 6 | 29 | All passed |

`docs/TESTING.md` maps each file to the proposal's phase 7.

### 6. Dependencies

`npm audit`, run on 2026-11-29:

- Frontend: 0 advisories.
- Backend before: 16 advisories. 12 were in development tools only (Vitest, Vite, Rollup and the dev server's file watcher) and had non-breaking fixes, which were applied. The full backend suite passed afterwards.
- Backend after: 4 advisories, all in the Prisma CLI's config loader (`prisma`, `@prisma/config`, `deepmerge-ts`, `effect`). The CLI only runs `prisma migrate deploy` at start-up and reads local files, so no request reaches that code. They are accepted for now (see `docs/DEPLOYMENT.md`).

### Bugs found during testing

1. **A new device's first incoming message failed until reload.** The error was "Missing Signed PreKey".
   - On a new device's first login, key publishing and the dashboard each built their own copy of the key store.
   - The new pre-keys went into one copy, while messages were decrypted with the other.
   - Worse, the stale copy could later save over the stored keys. In one run this reset Alice's trusted key for Bob to an old value.
   - Fixed in `frontend/src/crypto/keyManager.ts`, so every caller now shares one store. `keyManager.test.ts` fails on the old code and passes on the fix.
2. **Old devices caused duplicate resends.** Bob's older devices, still signed in, couldn't read new messages either, so they asked for resends too. Alice resent the same message twice.
   - Fixed: the request now carries the asking device's identity key, and the server only acts for the account's current device.
   - The server also refuses to resend a message twice.
   - Covered by `backend/tests/resend.integration.test.ts`.

### Not covered

- **Calls.** DTLS-SRTP in `chrome://webrtc-internals` needs a real microphone or camera, which the test browser doesn't have. Check it during a real call between two devices.
- **HTTPS with Caddy.** The configuration is validated, but the stack wasn't started, because the disk is nearly full.
- **Recovery is partial by design.** Messages from before a device switch aren't recovered, and neither are messages the sender no longer has a local copy of.

### How to repeat

1. Create two test accounts. Put their emails and the password in a file outside the repo, as lines `ALICE=...`, `BOB=...`, `PW=...`.
2. Start the traffic logger and run the frontend through it:

   ```bash
   node scripts/security/wirelog.mjs
   ```

   ```bash
   cd frontend && BACKEND_URL=http://127.0.0.1:4100 VITE_API_URL=/api VITE_SOCKET_URL=/ npx vite --host 127.0.0.1
   ```

3. Chat between `http://127.0.0.1:5173` and `http://localhost:5173`, then decode and search the capture:

   ```bash
   node scripts/security/wiredecode.mjs && grep -ac "your marker" scripts/security/out/wire-decoded.txt
   ```

4. Run the attacks. Pass a message id and a call id that belong to two other users:

   ```bash
   node scripts/security/attack.mjs /path/to/creds.env <messageId> <callId>
   ```

   The script stores a few junk messages from Alice to Bob, which you can delete afterwards.

Captures and results go to `scripts/security/out/`, which git ignores.
