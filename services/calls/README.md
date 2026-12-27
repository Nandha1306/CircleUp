# Calls service (port 8109)

Owns group audio/video calls: who may start or join, the call lifecycle and the
`calls` policy. Media travels through LiveKit, not through this service.

Run: `pnpm calls:migrate`, `pnpm calls:serve`, `pnpm calls:publish` with
`.env.calls.local` (see `config.example.env`). The service refuses to start
without the LiveKit settings.

LiveKit must send its webhooks to `POST /v1/calls/livekit/webhook` on the gateway,
signed with `LIVEKIT_API_KEY`. Without them calls work, but react more slowly.

Admins read, change, list and restore the policy at `/v1/admin/policies/calls`,
`/history` and `/rollback`. A restore saves the old values as a new version.

Admins with the `calls` permission can read `GET /v1/admin/totals/calls`: calls
started since 00:00 UTC and calls active now, without ids.

Lessons: [learning/services/calls](../../learning/services/calls/README.md).
