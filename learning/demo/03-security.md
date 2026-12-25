# 3. Security

Previous: [Reading the code](02-reading-the-code.md) · [Index](README.md) · Next: [gRPC and events](04-grpc-and-events.md)

## Three words to keep apart

| Word | Meaning | Can it be reversed? |
| --- | --- | --- |
| Encrypt | Hide data so only a key holder can read it | Yes, with the key |
| Hash | Make a fixed-size fingerprint of data | No |
| Sign | Prove who made the data and that it did not change | Not hidden at all |

TLS encrypts. OTP codes and refresh tokens are stored as hashes. JWTs are signed.

## Login from start to finish

```text
1. User enters email          → Identity creates a 6-digit code
2. Code is delivered          → the database keeps only its keyed hash (HMAC); locally it goes to a demo mailbox
3. User enters the code       → Identity checks it and marks it used
4. Identity creates a session → sends an access token and a refresh token
5. App uses the access token  → for 15 minutes
6. It expires                 → the refresh token gets a new pair
```

There are no passwords, so there are no passwords to leak or reuse.

## OTP

From [otp-rules.ts](../../services/identity/src/otp-rules.ts):

```ts
lifetimeMs: 5 * 60_000, maxAttempts: 5, resendCooldownMs: 60_000,
```

A code works for 5 minutes, allows 5 wrong tries, and can be resent after 60 seconds.

```ts
randomInt(0, 1_000_000).toString().padStart(6, '0')
```

`randomInt` is cryptographically secure; `Math.random()` can be predicted. `padStart` turns 42 into `000042`.

```ts
return createHmac('sha256', this.secret).update(JSON.stringify([email, id, code])).digest();
```

- **HMAC** is a hash that also needs a secret key.
- A plain hash is not enough: there are only one million codes, so an attacker with the database could try them all. Without the secret they cannot.
- Adding the email and id means the code works only for that person and that request.

```ts
timingSafeEqual(challenge.digest, this.digest(email, challenge.id, code))
```

A normal comparison stops at the first different byte, so its timing can leak information. This one always takes the same time.

## What is inside our JWT

From [tokens.ts:53](../../services/identity/src/sessions/tokens.ts#L53-L77). Example values are invented:

```text
header    { "alg": "ES256", "typ": "at+jwt", "kid": "key-1" }
payload   { "sub": "account-id", "sid": "session-id",
            "email": "a@example.test", "email_verified": true,
            "iss": "...", "aud": "...", "jti": "token-id",
            "iat": 1766570000, "exp": 1766570900 }
signature made with Identity's private key
```

| Field | Meaning |
| --- | --- |
| `alg` | Signing method. ES256 is an elliptic-curve signature |
| `typ` | What the token is for |
| `kid` | Which key signed it |
| `sub` | Subject: the account |
| `sid` | Session: this login |
| `iss` / `aud` | Who issued it / who should accept it |
| `iat` / `exp` | Issued and expiry times, in seconds |
| `jti` | Unique ID of this token |

There is no date of birth, because anyone holding a JWT can read it.

### Three token types

| `typ` | Audience ends with | Who gets it | Lifetime |
| --- | --- | --- | --- |
| `at+jwt` | nothing extra | A normal member | 15 minutes by default |
| `waiting+jwt` | `:waiting` | A teen waiting for a parent's approval | 15 minutes by default |
| `admin+jwt` | `:admin` | An admin after a second code | 5 minutes |

A waiting teen's token fails in every other service because `typ` and `aud` do not match.

### How it is checked

From [server.ts:51](../../packages/member-auth/server.ts#L51-L58):

```ts
await jwtVerify(token, this.config.publicKey, {
  algorithms: ['ES256'],
  typ: 'at+jwt',
  issuer: this.config.issuer,
  audience: this.config.audience,
```

- `algorithms: ['ES256']` blocks a known attack where the attacker changes `alg` in the token, for example to `none`.
- Identity has the **private** key and signs. Other services have the **public** key, so they can check tokens but not create them.
- **ES256 or HS256?** HS256 uses one shared secret, so every service that checks could also forge. We use HS256 only with LiveKit, because LiveKit's tokens work that way.

### What if the user logs out?

A signature stays valid until `exp`. So after the signature check, [requests.ts:95](../../packages/member-auth/requests.ts#L93-L96) asks Identity whether the session is still active:

```ts
const actor = await (await ready).member.verify(token);
await status.check(actor.userId, actor.sessionId);
principals.set(request, actor);
```

- **Benefit:** logout takes effect on the next request.
- **Cost:** one extra gRPC call per request, and member requests depend on Identity being up. We chose security over speed.

## Refresh tokens

A refresh token is 32 random bytes, not a JWT. The database stores only its SHA-256 hash. The login lasts at most 30 days, and refreshing does not extend that.

From [sessions/service.ts:128](../../services/identity/src/sessions/service.ts#L128-L132):

```ts
if (refresh.usedAt) {
  await queries.revoke(session.id, now, requestId);
  return undefined;
}
```

Each refresh token works once and is then replaced. This is **rotation**. If a used one appears again, someone may have stolen it. We cannot tell the thief from the user, so we end the whole login and both must sign in again.

**Why return `undefined` instead of throwing here?** A thrown error would run `ROLLBACK` and undo the revocation. The code commits first, then throws outside the transaction.

**Why plain SHA-256 here but HMAC for OTP?** A refresh token has 256 random bits, so it cannot be guessed by trying every value. Six digits can.

## Cookies on the web

From [transport.ts:12](../../services/identity/src/sessions/transport.ts#L12-L18):

| Setting | Protects against |
| --- | --- |
| `httpOnly: true` | Malicious page scripts reading the cookie (**XSS** theft) |
| `secure: true` | Sending the cookie over plain HTTP |
| `sameSite: 'strict'` | Another website sending requests as you (**CSRF**) |

The refresh cookie also has the path `/v1/auth/session`, so the browser sends it only there. The server checks the `Origin` header too. Mobile apps have no such cookies, so they receive the refresh token in the response body.

**Know this detail:** the web response still contains the short-lived access token. Only the refresh token is hidden from JavaScript.

## TLS and mTLS

**TLS** is the S in HTTPS. When connecting:

1. The server shows its certificate.
2. The client checks that a trusted **certificate authority (CA)** signed it and that the name matches.
3. Both sides agree on a secret key, and everything after that is encrypted.

**mTLS** adds one step: the client shows a certificate too, and the server checks it.

| File | Meaning |
| --- | --- |
| `ca.pem` | The CA's public certificate, used to check others |
| `cert.pem` | This service's public ID card |
| `key.pem` | This service's private key; never shared |

From [packages/server/index.ts:43](../../packages/server/index.ts#L43-L52):

```ts
return httpsServer({
  key: readFileSync('/run/tls/key.pem'),
  cert: readFileSync('/run/tls/cert.pem'),
  ca: readFileSync('/run/tls/ca.pem'),
  requestCert: true,
  rejectUnauthorized: true,
}, handler);
```

- `requestCert: true` asks the client for a certificate. This is what makes it mutual.
- `rejectUnauthorized: true` closes the connection if that certificate is not trusted.

### Fingerprints: which service is calling?

All services share one CA, so mTLS alone proves only "one of our services". From [control.ts:121](../../services/calls/src/control.ts#L121-L125):

```ts
function fromEvents(call) {
  const presented = call.getAuthContext().sslPeerCertificate?.fingerprint256;
  return presented?.toUpperCase() === config.eventsFingerprint.toUpperCase();
}
```

(Type annotations are removed here for reading.) A fingerprint is the SHA-256 hash of a certificate. Calls accepts only the Events certificate. The limit is that a renewed certificate has a new fingerprint, so the setting must be updated too.

### Local certificates

[certificates.ts](../../scripts/local/certificates.ts) runs OpenSSL to create our own CA and sign each certificate for one day (`-days 1`). `serverAuth` certificates are for servers and `clientAuth` certificates are for clients.

## Admin MFA

An admin needs two proofs: the email code and a 6-digit authenticator code (**TOTP**). The app and server share a secret and calculate a new code every 30 seconds.

From [admin.ts:103](../../services/identity/src/admin.ts#L97-L125):

- `window: 1` also accepts the code just before or after, because clocks differ slightly.
- `last_counter<$2` makes each code work once, so a copied code fails.
- More than 5 tries in 5 minutes returns 429.
- The admin token contains `grants`, such as `{ domain: 'media', type: 'region', id: 'IN' }`. That admin can change media rules only for India.

## Teens and parents

[rules.ts](../../services/identity/src/guardians/rules.ts) decides this each time: under 18 and no approved parent means waiting. Nothing is stored, so turning 18 needs no update; the next refresh gives a normal token. Groups never sees the date of birth. It asks Identity "is this person eligible?" and gets only yes or no.
