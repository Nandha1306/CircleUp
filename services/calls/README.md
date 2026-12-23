# Calls service (port 8109)

Owns group audio/video calls: who may start or join, the call lifecycle and the
`calls` policy. Media travels through LiveKit, not through this service.

Run: `pnpm calls:migrate`, `pnpm calls:serve`, `pnpm calls:publish` with
`.env.calls.local` (see `config.example.env`). The service refuses to start
without the LiveKit settings.

Lessons: [learning/services/calls](../../learning/services/calls/README.md).
