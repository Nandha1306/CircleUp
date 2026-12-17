# MK-03 · Media reservations

Branch: `feat/mk-03-media-reservations`. Reviewer: Niviya.

This increment implements storage reservations in PostgreSQL. Object storage only
generates private keys. Identity, membership and effective policy use explicit
local fixtures. File bytes, worker processing, album listing and downloads belong
to later stories. The returned upload URL describes MK-04; it currently returns 404.

## Run the local demo

From the repository root, use the ignored `.env.local` with the dedicated
`circleup_media` database and `circleup_media_app` user. `.env.example` lists the
connection settings. Do not commit the real password.

```sh
pnpm media:db:check
pnpm media:migrate
pnpm media:demo
```

Open <http://127.0.0.1:8106/docs>. The demo binds to loopback and refuses production
mode. The service without configured adapters returns 503 for reservations and
readiness. `/healthz` is liveness; `/readyz` checks database tables. The normal
`pnpm dev media` command does not enable demo adapters; use `pnpm media:demo`.

The migration creates `media.albums`, `media.photo_reservations` and
`media.schema_migrations`. It is transactional and repeatable. It refuses to run
outside the dedicated `circleup_media` database. Migrations use the existing
application user; no PostgreSQL administrator password is needed by the backend.

## Swagger demonstration

1. Click **Authorize**, enter `local-media-demo-member` (without `Bearer`), and
   authorize. This is a public development fixture, not a real credential.
2. Expand `POST /groups/{groupId}/photos`, then **Try it out**.
3. Use group `00000000-0000-4000-8000-000000000003` and an Idempotency-Key such as
   `mk03-review-photo-0001`.
4. Submit the body below. Expect 201 with photoId, gateway-relative uploadUrl,
   uploadToken and expiresAt. The private object key is never returned.

```json
{
  "contentType": "image/jpeg",
  "bytes": 10000000
}
```

Repeat the same key/body: the same grant returns, with no extra quota reserved.
Change bytes while keeping the key: expect 409 `IDEMPOTENCY_MISMATCH`.
Use a new key for another 10 MB reservation: expect 201. Use a third key for
another 10 MB: expect 409 `QUOTA_EXCEEDED`.

Additional examples, each with a new key:

| Case | Expected result |
| --- | --- |
| `bytes: 10000001` | 413 `IMAGE_TOO_LARGE` |
| `contentType: "image/gif"` | 415 `UNSUPPORTED_IMAGE_TYPE` |
| `bytes: 0` or missing key | 400 |
| Clear authorization | 401 |
| A different valid group UUID | 403 |

Fixture limits are 10,000,000 bytes/image and 20,000,000 bytes/group. They are demo
values, not confirmed product defaults. Reservations expire after 15 minutes.
A cleanup pass runs every 30 seconds; new reservations also release expired quota
for their group in the same transaction. An expired key returns 409; use a new key.
Restarting the service preserves reservations in PostgreSQL.

In pgAdmin, select `circleup_media`, open Query Tool and inspect metadata without
selecting upload tokens:

```sql
SELECT group_id, used_bytes, reserved_bytes FROM media.albums;
SELECT id, group_id, bytes, content_type, status, object_key, expires_at
FROM media.photo_reservations ORDER BY created_at DESC;
```

## Validation and review

```sh
pnpm lint
pnpm exec tsc --noEmit
pnpm contracts
pnpm test
pnpm build
pnpm media:test:db
```

Database tests require the migration and use temporary groups that are removed
afterwards. They do not truncate data. They check simultaneous quota reservations,
concurrent idempotency, changed-request conflicts, image size limits, expiry,
restart recovery, used-byte accounting and transaction rollback after an adapter
failure. Database tests are skipped in ordinary `pnpm test` and run explicitly
with `pnpm media:test:db`.

The full `pnpm typecheck` currently also checks Android, whose installed workspace
is missing Expo/React Native dependencies and `expo/tsconfig.base`. Backend/root
type checking can be verified separately using `pnpm exec tsc --noEmit`.

For the staff review: demonstrate real PostgreSQL reservation responses and quota
correctness. Explain that storage and authorization providers are fixtures. This
does not demonstrate file upload or real identity integration.

Before real integration, confirm Identity token validation with Nandha,
MembershipService checks with Pavi, and effective photo policy/feature state with
Niviya. Use bounded, fail-closed calls to the contracts in `docs v2/internal.proto`.
Keep these providers injected into the route. Real private storage is MK-04;
events and processing are MK-05/MK-06. PR review and tracker reconciliation remain
pending; do not mark this story Done solely on the local demo.

## Local evidence · 17 December 2026

- Connected as `circleup_media_app`; migration applied and a second run skipped it.
- Seven PostgreSQL integration tests passed, including 12 concurrent requests
  admitting exactly two 10 MB reservations within a 20 MB quota.
- Live HTTP checks returned 201 for a reservation and its retry, 409 for a changed
  payload, 413 for excess size, 415 for GIF, 401 for missing credentials and 403 for
  a non-member group. Only smoke-test rows were removed afterwards.
- Swagger UI, OpenAPI, JavaScript assets, health and readiness returned HTTP 200.
- Lint, backend/root types, OpenAPI/event/RPC validation, builds and service bundle
  checks passed. Full workspace type checking is pending the existing Android
  dependency setup described above. Independent review is pending.
