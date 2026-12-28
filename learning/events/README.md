# Events

[Handbook](../README.md)

1. [Create an event and answer it](01-events.md).
2. [Start a circle call from an event](02-event-calls.md) — CU-059 call endpoint,
   private Calls client, retries and acceptance checks.

[03. Event screens and API state](03-screens.md) covers the browser and native clients.

Before CU-058, port 8110 and the four operations existed only in the contract.
Now the local launcher migrates a dedicated PostgreSQL database, starts Events
and passes its address to APISIX. Existing Groups and Identity data stay in their services.
[Run and test the API](../../services/events/README.md).

[04. Try the screens and see browser evidence](04-acceptance.md)

[Notify everyone](../notifications/04-announcements.md) explains how a saved
request reaches another member’s inbox and how retries avoid duplicate rows.

## Running alongside Calls

The release integration keeps Calls on port 8109 and Events on 8110 in
[the inventory](../../packages/service-inventory.json). The gateway maps each
OpenAPI operation to its service by port. The [local launcher](../../scripts/local/app.mts)
creates separate circleup_calls and circleup_events databases. It passes the
actual Calls listener URL from the providers and the Events listener URL to
APISIX. Local Calls also starts LiveKit, so keep ports 7880 through 7882 free.

5. [Create and vote in group polls](05-polls.md) covers CU-074, its database
   transactions, safe realtime invalidations and verification.

6. [Close polls and update live views](06-poll-closing.md) covers CU-075,
   final snapshots, automatic closure and the inbox dependency.
7. [Poll screens](07-poll-screens.md) covers CU-123 and uses the poll closure from lesson 06.
8. [Create an event from a winner](08-event-from-winner.md) covers CU-060 and the editable draft.
9. [Turning events on and off](09-event-settings.md) covers the admin settings page.
10. [Edit or cancel an event](10-edit-cancel.md) covers versions, moved reminders and the notices.

[Event reminders](02-reminders.md) explains how scheduled times reach the inbox.
