# Local member load test

These scripts use Node only. They measure real requests through the local app,
with 10, 50, 100 and 200 distinct signed-in users. They do not tune limits or
make claims about production capacity.

Start the local app, then use its member and dashboard addresses:

```powershell
node scripts/load/prepare-users.mjs http://localhost:5173 http://localhost:5175 .tmp/load-credentials.json
node scripts/load/run.mjs http://localhost:5173 .tmp/load-credentials.json .tmp/load-results.json
```

`prepare-users` creates 200 synthetic adult accounts with unique `example.test`
emails, verifies their codes using the launcher's local fixture mailbox, and
saves short-lived access tokens. The credential file is sensitive: keep it in
ignored `.tmp`, never commit it, and delete it after the test. This fixture
mailbox exists only in the local launcher; it is not an authentication bypass
for deployed services.

`run` sends five sequential unread-count requests per user, while each tier's
users run concurrently. It records p50 (typical), p95 (95% completed within this
time), maximum latency, HTTP/network failures, throughput and machine details.
It consumes every response body before timing ends. A failed or timed-out
request remains in the numbers rather than disappearing from the sample.

The scripts reject remote hosts and duplicate user ids. `runLoad` also accepts
an explicit `/v1/` path, tier list and round count for focused local experiments.
This measurement has no pacing or think time, so it is an intentionally bursty
read workload, not a full simulation of people using every feature.

Run the harness checks with
`node node_modules/vitest/vitest.mjs run tests/load-run.test.mjs`.

See [the measured report](../../docs/implementation-plan-load-report.md) and
[member support data](../../learning/shared/05-member-support-data.md).
