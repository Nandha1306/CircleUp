# 1. Replay release integration

[Index](README.md) · Previous: none · Next: [Live updates](02-live-updates.md)

Before: the replay branch replaced both application entry points with its member host. After: release keeps its current login, Inbox and Albums, while explicit member mode opens the realtime Groups/Location host. Both hosts remain separate session lifetimes; a combined navigation/session adapter is future work once the owning auth and Groups interfaces agree. No shared-session integration between these hosts is claimed.

For web, use `pnpm web:member` or build with Vite's `--mode member`. The [entry point](../../apps/web/src.tsx) selects it explicitly:

```tsx
import.meta.env.MODE === 'member'
  ? <RealtimeMemberApp/>
```

`===` compares the configured mode with the text `member`. The conditional expression chooses the realtime component only for that mode. Other modes keep release's existing application selection. The invitation fragment is read inside the mounted realtime host, rather than at module import, so importing the component cannot consume an invitation intended for the default application. Session disposal clears its saved invitation.

On mobile, `EXPO_PUBLIC_REALTIME_MEMBER=1` selects [RealtimeMemberApp](../../apps/mobile/RealtimeMemberApp.tsx). The normal login and Photos slot remain the default. In a release build, this host requires explicit HTTPS Identity, Groups, Location and Realtime origins and a WSS socket URL; missing configuration shows a connection message before sign-in. Development may use the documented loopback fixtures. Rebuild the app after changing Expo public environment variables.

The producer-to-screen flow is: owner transaction writes an outbox event, the publisher sends its stable UUID, GroupFeed validates it and appends safe invalidation metadata, then the socket client reloads authorized snapshots. A cache failure leaves the delivery unacknowledged. Malformed events have a five-attempt quarantine budget. Replayed metadata is bounded and disposable; it is not a durable business-effect ledger.

In [GroupFeed](../../services/realtime/src/group-feed.ts), append precedes acknowledgement:

```ts
await this.replay.append(invalidation.groupId, invalidation.id, invalidation.kind);
await this.stream.ack(entry.id);
```

`await` waits for each operation. This order avoids acknowledging an event before its cache effect exists. Duplicate deliveries are harmless within retained replay history. Expired or reset history tells clients to reload a fresh snapshot instead of inventing missing history. Server membership checks still decide access; client labels never grant authorization.

Apply the documented Groups and Location owner migrations before starting their APIs and publisher workers. CI runs full checks, Media PostgreSQL acceptance, replay/adapter integration and actual producer-to-Chromium recovery against disposable providers. Production gateway/private TLS, physical-device testing, email delivery and A06 proactive invalidation remain separate acceptance boundaries. The simulated map positions are fixtures.

When verifying a PR, inspect `gh pr checks 35` as well as the Actions run list.
A successful manual run can exist while old PR checks still fail. The previous
documentation commit used `[skip ci]`, which suppressed automatic PR workflows.
This follow-up commit deliberately omits that marker so the PR receives actual
checks. A queued or running check is still pending; record acceptance only after
the PR's required checks pass. Use `gh pr checks 35 --watch` to follow them.
