# Calls service lessons

Group audio and video calls (backend). Read in order.

1. [Overview and request flow](01-overview.md)
2. [Database and one call per group](02-database.md)
3. [Start and join, line by line](03-start-and-join.md)
4. [LiveKit tokens and security](04-tokens-and-security.md)
5. [Sweeper, ending and removal](05-sweeper-and-ending.md)
6. [Policy, events and local wiring](06-policy-events-wiring.md)
7. [Tests, troubleshooting, limits and interview questions](07-tests-limits-interview.md)
8. [The web call screen](08-web-client.md)
9. [Ringing and decline](09-ringing-and-decline.md)
10. [LiveKit webhooks](10-livekit-webhooks.md)
11. [Starting calls for events](11-event-calls.md)
12. [Mobile call screen](12-mobile-calls.md)
13. [One-to-one calls](13-one-to-one-calls.md)

Source: [services/calls](../../../services/calls). Contract:
[openapi.json](../../../docs%20v2/openapi.json) (operations on port 8109).

**Status:** backend, web call screen and mobile call screen implemented.
Two-browser web media verification passed on 24 Dec 2026 with fake microphones
and cameras. The mobile code passes type checks and tests with a faked LiveKit;
the Android build and a real-phone test are still pending. See
[lesson 12](12-mobile-calls.md).

## Before and after

| Before | After |
| --- | --- |
| Calls existed only in the contract | A service on port 8109 with its own database |
| Events came from Groups, Location, Identity, Media | Calls also publishes `calls.events` |
| Local stack: PostgreSQL and Valkey | Also a LiveKit server |
| Circle screen without calls | Start, join and take part in calls on the web and, not yet tried on a device, on the phone |
| An incoming call showed only inside its open circle | It rings on every page, and people can decline |
| Every call rang the whole circle | A member can call one other member privately (still one live call per circle) |
