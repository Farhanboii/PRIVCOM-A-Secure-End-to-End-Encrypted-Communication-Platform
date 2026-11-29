## Security analysis

This document covers the threat model, what we found when we audited and tested the system, how each finding was fixed, measured performance, and what we learned. The evidence for the results is in `docs/SECURITY_TEST_REPORT.md` and the automated tests in `docs/TESTING.md`.

### Threat model

**What we protect:** message content, account credentials, private keys, and the integrity of calls.

| Attacker | Can do | Should not be able to |
| --- | --- | --- |
| Someone on the network (public Wi-Fi, a proxy) | Watch and change traffic | Read or change messages, steal sessions |
| The server or a database leak | Read every table, change what the server sends | Read messages, log in as users, forge messages |
| Another user of the app | Call the API with their own valid token | Read or change other people's messages, calls or keys; impersonate anyone |
| Someone with no account | Send any request | Get past authentication, guess passwords quickly, crash the server with bad input |

**Out of scope:**
- A user's own device being compromised. Malware in the browser can read what the user reads.
- Hiding who talks to whom and when (metadata).
- Attacks on the browser, the operating system or the Signal library itself.

### How the proposal's risks are handled

| Risk (proposal 1.2) | Control | Where |
| --- | --- | --- |
| Unauthorized access to conversations | Every route and socket needs a live session. Users only see their own messages and calls. | `middlewares/authenticate.ts`, `services/message.service.ts`, `services/call.service.ts` |
| Credential theft | bcrypt (cost 12), equal timing for unknown emails, login lockout after 5 failures, refresh tokens stored as hashes and rotated, HTTPS in deployment | `services/auth.service.ts`, `middlewares/rateLimiters.ts` |
| Server-side disclosure of messages | Signal end-to-end encryption in the browser. The server stores ciphertext only. | `frontend/src/crypto` |
| Insecure message delivery | Authenticated Socket.IO, validated payloads, acknowledgements, TLS in deployment | `backend/src/sockets` |
| Compromised cryptographic keys | Keys made and kept in the browser. Forward secrecy through the Double Ratchet. Key-change warnings and safety numbers. | `crypto/keyManager.ts`, `crypto/signalStore.ts`, `crypto/fingerprint.ts` |
| Unprotected audio and video signalling | Signals relayed only between the two people in a live call. Media encrypted by WebRTC (DTLS-SRTP). | `sockets/calls.ts`, `components/CallPanel.tsx` |
| Excessive exposure of personal data | Search returns only public fields. Errors carry no internal details. No plaintext previews. | `controllers/user.controller.ts`, `middlewares/errorHandler.ts` |

### Findings

We audited the original code, then ran it and tested each issue. Every finding below was confirmed by running it, then fixed, then covered by a test.

**Encryption and keys**

| # | Finding | Severity | Fix |
| --- | --- | --- | --- |
| 1 | Messages of 32 characters or fewer were stored in full as a plaintext "preview" next to the ciphertext | Critical | Removed. Only ciphertext and the ratchet header are sent. |
| 2 | Keys were regenerated on every page load, so earlier messages could no longer be decrypted | Critical | Keys are created once per device and kept. The bundle is re-uploaded only when the server's copy differs. |
| 3 | The recipient could never read a message in the chat window. Each message was decrypted twice, and a Signal message key works only once. | High | Each message is decrypted once and the result cached on the device. |
| 4 | The client trusted any identity key, so the server could swap keys unnoticed (man in the middle). The library also skips its own trust check on incoming messages. | High | Trust on first use, key-change warnings with sending paused, safety numbers, and a check of the published key before sending |
| 5 | Two people could receive the same one-time pre-key | High | Claimed in one statement with `FOR UPDATE SKIP LOCKED` |
| 6 | Anyone could use up another user's one-time pre-keys | Medium | 30 bundle fetches per 15 minutes per user, automatic top-up |
| 7 | The attachment decryption key was stored on the server | High | Refused by the API. It belongs inside the encrypted message. |
| 8 | Sign-up through the UI failed: the key manager needed a user id that only exists after sign-up | High | The identity is created before sign-up and filed under the new id afterwards. |
| 9 | On a new device's first login, two copies of the key store were built. The first incoming message failed, and the stale copy could save over the stored keys. (Found during the final security test.) | High | One shared store per user |
| 10 | Messages sent while a contact changed devices were lost | Medium | Key check before sending, plus a resend step limited to the current device |

**Authentication and sessions**

| # | Finding | Severity | Fix |
| --- | --- | --- | --- |
| 11 | Refresh tokens were stored unhashed | High | Stored as SHA-256 hashes and rotated on every use |
| 12 | An access token kept working for 15 minutes after logout, and the client never called `/logout` | Medium | Tokens carry a session id that is checked on every request. The client logs out on the server. |
| 13 | No token refresh: an expired access token sent the user to the login page and deleted a valid refresh token | Medium | Automatic refresh, with one refresh at a time |
| 14 | Login timing showed which emails were registered (190 ms against 3 ms) | Medium | The same bcrypt work for unknown emails (now 205 ms against 192 ms) |
| 15 | No login rate limit: 40 wrong passwords in a row went through | High | 5 failures per IP and email per 15 minutes |
| 16 | Private keys stayed in the browser after signing out | Medium | "Sign out and erase keys" removes them |

**Real-time and calls**

| # | Finding | Severity | Fix |
| --- | --- | --- | --- |
| 17 | Any user could send fake call events and unsaved messages to anyone over the socket | High | Relayed only between the two people in a live call. Messages go through validation and storage. |
| 18 | A socket kept working after its token expired | Medium | Closed at expiry, with `session:expired` sent first |
| 19 | Tokens were accepted in the socket URL, where they end up in logs | Medium | Refused |
| 20 | Calls never connected: network candidates were gathered but never sent | High | The offer and answer wait for candidate gathering. Later candidates go over `signal:ice-candidate`. |
| 21 | A finished call could be made active again | Low | Status moves only forward |
| 22 | A sender could mark their own message as read | Low | Only the recipient can |

**Server and deployment**

| # | Finding | Severity | Fix |
| --- | --- | --- | --- |
| 23 | Internal error text (parser and Prisma messages) reached clients | Medium | Generic messages; details go to the log only |
| 24 | CORS allowed every site, with credentials, when `CLIENT_ORIGIN` was unset | High | Explicit origins only, `*` refused, required in production |
| 25 | Docker: the frontend image didn't build, the default secret was too short, the Prisma client wasn't generated and migrations never ran | High | Fixed images. Secrets must be set. Migrations run at start. Containers run as unprivileged users. |
| 26 | Without a `.gitignore`, the first push would have uploaded `backend/.env` with the real JWT secret | High | `.gitignore` covers every `.env` file |
| 27 | No HTTPS setup, so browsers would block calls on other devices | Medium | Caddy with automatic certificates (`docker-compose.https.yml`) |
| 28 | 12 dependency advisories in development tools | Low | Updated. 4 remain in the Prisma CLI, which no request reaches. |

### Results

| Check | Result |
| --- | --- |
| Backend integration tests (real PostgreSQL) | 111 of 111 pass |
| Frontend unit tests (real Signal library) | 29 of 29 pass |
| Plaintext on the wire, without HTTPS | 0 hits in 254 decoded WebSocket frames |
| Plaintext in the database | 0 rows |
| Attacks on tokens, access control, input, socket, brute force, headers | 21 of 21 refused |
| Safety numbers | Match on both devices, change with a new device |
| Device switch | New device detected before sending; lost messages recovered |

### Performance

Measured on the development laptop (Linux). The backend ran in development mode with query logging on, so production numbers should be lower. The scripts are `frontend/src/crypto/crypto.bench.ts` (`npx vitest bench --run`) and `scripts/perf/latency.mjs`.

**In the browser (Signal library, in Node):**

| Operation | Mean |
| --- | --- |
| Generate an identity key pair | 3.0 ms |
| Generate 20 one-time pre-keys (one upload) | 58.8 ms |
| Create two devices and start a session (X3DH) | 47.0 ms |
| Encrypt and decrypt one message, same direction | 0.95 ms |
| Encrypt and decrypt one reply (adds a Diffie-Hellman step) | about 10.7 ms |
| Compute a safety number | 75.6 ms |

**On the server:**

| Operation | Median | 95th percentile |
| --- | --- | --- |
| Log in (bcrypt cost 12) | 205.5 ms | 226.5 ms |
| Log in with an unknown email | 192.0 ms | 192.0 ms |
| Send a message over REST | 5.8 ms | 8.2 ms |
| Load a conversation (50 messages) | 4.2 ms | 6.4 ms |
| Look up a contact's identity key | 2.4 ms | 3.7 ms |
| Socket: send until the recipient receives it | 12.0 ms | 12.9 ms |

**Size.** Encryption adds about 100 to 220 bytes to a message:

| Message | Plaintext | Stored ciphertext |
| --- | --- | --- |
| A 30-character message | 30 | 132 characters |
| A 35-character message | 35 | 152 characters |
| A first message, which carries the X3DH keys | 39 | 260 characters |

The frontend bundle is 719 KB (238 KB gzipped), mostly React and the Signal library.

**What this means:**
- The cost of encryption is small next to network time. A message costs about 1 ms of crypto against a 12 ms round trip on the same machine.
- Login is the slowest step on purpose: bcrypt cost 12 makes each password guess about 200 ms of server work.
- The unknown-email login takes almost the same time, so timing no longer reveals who has an account.

### Lessons learned

- **Encryption is easy to undo around the edges.** The Signal library was used correctly, but a convenience preview stored short messages in plain text next to the ciphertext. Auditing what is stored and sent mattered more than auditing the cipher.
- **One-time keys must really be one-time.** Signal message keys work once. Decrypting the same message twice, or handing the same pre-key to two people, broke conversations. That shaped the caching and the database locking.
- **Trust needs a user decision.** Encryption without key verification still lets a server swap keys. Trust on first use, warnings and safety numbers make a swap visible, and the user has to accept a new key.
- **The library has gaps.** `libsignal-protocol-typescript` doesn't await its own trust check for incoming messages, so a changed key was caught in our store instead.
- **Concurrency bugs hide in normal flows.** Two of the worst bugs were races: two pre-key claims, and two copies of the key store on a new device's first login. Neither showed up in single-step tests. Both were found by running real multi-step scenarios.
- **Logout has to mean logout.** JWTs alone can't be revoked. Tying each token to a session row that is checked on every request fixed that, for one small database lookup per request.
- **Test what you claim.** Searching a capture for plaintext is only valid if the WebSocket frames are unmasked first. A plain search would have passed even with plaintext there.
- **Secrets leak through process, not code.** The biggest near miss was the missing `.gitignore`, which would have published the JWT secret.

### Limitations and future work

- **TURN server.** Only a public STUN server is configured, so some calls between networks (for example strict mobile carriers) may connect without media. A TURN server fixes this. It wasn't in the proposal.
- **Metadata.** The server sees who messages whom and when.
- **Multiple devices.** One active device per account. History doesn't move to a new device, by design.
- **Key storage.** Private keys are in browser storage, readable by any script running on the page. A strict content security policy reduces that risk. Non-extractable WebCrypto keys would be stronger, but the Signal library doesn't support them.
- **First contact.** The first key is trusted automatically. Comparing safety numbers is up to the users.
