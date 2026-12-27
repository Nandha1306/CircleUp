# 07. Tests, troubleshooting, limits and interview questions

Previous: [Policy and wiring](06-policy-events-wiring.md) · [Index](README.md) · Next: [Web screen](08-web-client.md)

## Tests

| File | Needs | Covers |
| --- | --- | --- |
| `tests/calls.test.ts` | nothing | token claims, config rules, policy values, event mapping |
| `tests/calls-db.test.ts` | PostgreSQL | lifecycle, access, races, retries, sweeper, policy |
| `tests/calls-policy-history-db.test.ts` | PostgreSQL | policy history pages, restore, stale versions, retries, admin scope |
| `tests/policy-history-screen.test.ts` | Chrome and `POLICY_HISTORY_SCREEN_TEST=1` | the admin page's history and restore buttons, with fake replies |
| `tests/calls-livekit.test.ts` | LiveKit | rooms, token accept/refuse, removal |
| `tests/calls-ui.test.ts` | nothing | screen logic with a fake room and fake API |
| `tests/mobile-calls.test.ts` | nothing | phone media room cleanup and the request timeout, with a fake LiveKit |
| `tests/calls-web.test.ts` | everything above plus Valkey and Chrome | two browser contexts in one call (passed locally, 23 Dec 2026) |
| `tests/calls-control.test.ts` and `tests/calls-control-db.test.ts` | private gRPC server; database suite also needs PostgreSQL | Events certificate, request validation, membership, idempotency and dependency errors |

Without the variables, the database, LiveKit and browser suites are **skipped**,
not passed. On 23 Dec 2026 all 14 database tests, the LiveKit test and the
browser test passed locally on Windows with Node 22 and Chrome fake devices.
A two-person call was also made by hand-run script in the full local app (`pnpm local:up`)
on 23 Dec 2026. Two Chrome windows used the gateway, joined the same call, received
audio, left and ended it. Chrome supplied a fake camera and microphone.
Real microphones, phones, 4G and load have not been tested.

On 24 Dec 2026, a separate two-browser check against the local app used fake
camera and microphone devices. Both browsers received audio and video data,
mute and unmute worked on each side, leaving removed the remote participant,
and ending closed the call. This checks the web call path only; it is not a
phone test. The mobile call screen has its own tests with a faked LiveKit; its
Android build and real-phone test are pending ([lesson 12](12-mobile-calls.md)).

```bash
# Database suite (use a throwaway database)
CALLS_TEST_URL=postgres://USER:PASS@127.0.0.1:PORT/DB pnpm exec vitest run tests/calls-db.test.ts

# LiveKit suite
export LIVEKIT_KEYS="APIlocal: $(node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))")"
docker run -d --name circleup-calls-test-livekit -e LIVEKIT_KEYS -p 127.0.0.1:47880:7880 \
  -v "$PWD/scripts/local/livekit.yaml:/etc/livekit.yaml:ro" \
  livekit/livekit-server:v1.9.1 --config /etc/livekit.yaml --node-ip 127.0.0.1
LIVEKIT_TEST_URL=http://127.0.0.1:47880 LIVEKIT_TEST_KEY=APIlocal \
  LIVEKIT_TEST_SECRET="${LIVEKIT_KEYS#*: }" pnpm exec vitest run tests/calls-livekit.test.ts
docker rm -f circleup-calls-test-livekit
```

On Windows Git Bash, prefix `docker run` with `MSYS_NO_PATHCONV=1` and use
`$(pwd -W)` in place of `$PWD`.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Service exits: `LIVEKIT_... are required` | settings missing |
| Start returns 503 | LiveKit or database unreachable |
| Start returns 403 `GROUP_UNAVAILABLE` | group has fewer members than the Groups minimum |
| Connects but no audio/video | UDP 7882 / TCP 7881 blocked |
| Every Docker command says `input/output error` | the disk holding Docker data is full: free space, restart Docker |

## Current limits and what comes next

| Today | Why | Change it when |
| --- | --- | --- |
| Sweeper polls every 5 s, helped by [webhooks](10-livekit-webhooks.md) | simple, self-repairing | many calls: poll less often |
| Sweeper handles 4 calls at once in one process | simple and bounded | passes take longer than 5 s |
| Local signaling goes straight to LiveKit, not through APISIX | local development | deployment design |
| No TURN server | everything runs on one computer | real networks (TURN relays media through firewalls) |
| Events can start a call through private gRPC `StartEventCall` | Events caller integration is pending its merge | wire Events to the configured Calls control address |
| Mobile calls work only on the open circle screen, and are untried on a real phone | first version; Android build and device test pending | the device test runs; CU-121 adds ringing elsewhere |
| Switching to another tab of the app leaves the call | the circle screen is closed, and media must not stay hidden | a call bar that stays across screens is designed |
| "Circle owner" or "Member 2" can replace a name | Identity could not be asked for [member names](../../groups/06-real-member-names.md) | names are cached if Identity outages matter |
| Ringing only while the web app is open | in-app only ([Ringing](09-ringing-and-decline.md)) | push notifications are built |
| Gateway compose has no LiveKit or calls database | real deployment settings are undecided | deployment design |

## Exercises

1. Change the unanswered timeout to 90 s. Which test must change?
2. Allow only the owner to start video calls. Where does the check belong?
3. Remove `FOR UPDATE` from `lockCall` and run the cap test a few times. Explain it.
4. Add an end reason `removed` for calls ended because the last member lost access.

## Interview questions

**1. Why an SFU instead of peer-to-peer?** Each person uploads once, not once per
other person.

**2. Does media pass through the Calls service?** No. It goes to LiveKit. Calls
only decides access and records state.

**3. What is signaling?** The messages that set up a connection, before and
beside the media.

**4. How is one live call per group guaranteed?** A partial unique index, plus a
per-group lock that gives a clean 409.

**5. Why both?** The lock gives good behaviour; the index is the guarantee.

**6. How can the cap never be exceeded?** `FOR UPDATE` on the call row makes the
count and insert happen one request at a time.

**7. What is idempotency?** Sending a request twice has the effect of sending it once.

**8. Why not store the token for replays?** A stored token is a secret at risk,
and it expires in 60 s anyway.

**9. Why create the room before commit?** So a failure leaves no half-made call.

**10. What is the cost of that?** A database connection and locks are held during
a network call (limited to 3 s).

**11. What does fail closed mean?** If membership cannot be checked, refuse (503).

**12. Why does the sweeper do the opposite and keep people?** It would be removing
already-approved users because of an outage. It retries next tick.

**13. Where does the user id come from?** The verified login token only.

**14. Why 404 for a call from another group?** So ids cannot be probed across groups.

**15. Can a removed user rejoin with an old token?** Briefly, if the room still
exists. The sweeper removes them again.

**16. Why `auto_create: false`?** Otherwise any valid token would recreate a deleted room.

**17. Why is the token only 60 s?** It is needed only to connect; a leaked one
quickly becomes useless.

**18. Why an outbox instead of publishing directly?** A crash between saving and
publishing would lose the event.

**19. Can an event arrive twice?** Yes. Publishing retries, so consumers must
tolerate duplicates.

**20. How is `call.ended` queued only once?** The status `UPDATE` matches only
one caller.

**21. What happens if a tab is closed?** LiveKit drops them; after 30 s the
sweeper marks them left and ends an empty call.

**22. Two service instances: two sweeps?** No, an advisory lock allows one.

**23. Why snapshot the policy on the call?** A later change must not alter a
running call.

**24. What is optimistic concurrency?** Saving only if the version you read is
still current.

**25. Why is the call logic not inside the React component?** It can be tested
without a browser and reused by mobile with a different room.

**26. Why load `livekit-client` with `import()`?** It is large; only people who
join a call download it.

**27. Where is the room token kept?** In a local variable during `join`. Never in
state, storage, URLs or logs.

**28. The user leaves while the join request is still running. What happens?** The
`attempt` number no longer matches, so the result is undone: disconnect and leave.

**29. How is a hidden live microphone prevented?** The screen is keyed by group;
unmounting stops every track and disconnects.

**30. Why can a user with a blocked microphone still join?** Listening needs no
permission; only sending does.

**31. What is autoplay blocking?** Browsers may refuse to play sound until the
user clicks, so we show "Turn on sound".

**32. Why keep the call during an API outage?** Media flows through LiveKit; a
failing status request does not mean the call ended.

Previous: [Policy and wiring](06-policy-events-wiring.md) · [Index](README.md) · Next: [Web screen](08-web-client.md)
