# PA-A07 · Measure the local demo

Use synthetic accounts only. Stop Groups, Location and Vite first. Keep PostgreSQL
running. The runner binds loopback ports 8102, 8105 and 5173. It creates and then
drops a random PostgreSQL schema in a local test database. Use a dedicated test
database with permission to create schemas. Run from the repository root on the
PA-A06 map branch or a descendant with those files.

## Run in PowerShell

Install Python 3 and Node dependencies first. A temporary virtual environment
keeps browser automation tools outside the app dependency tree.

```powershell
pnpm install --frozen-lockfile
$venv = Join-Path $env:TEMP 'circleup-pa07'
py -3 -m venv $venv
$env:PA07_PYTHON = Join-Path $venv 'Scripts/python.exe'
& $env:PA07_PYTHON -m pip install playwright
& $env:PA07_PYTHON -m playwright install chromium
$env:PGPASSWORD = docker exec circleup-groups-db printenv POSTGRES_PASSWORD
$env:GROUPS_TEST_URL = 'postgresql://groups_user@127.0.0.1:5432/circleup_groups'
pnpm exec tsx scripts/pa-a07.ts
```

If using an existing Chromium binary, set PA07_CHROMIUM to its full path.
A port conflict means another local service is still listening. A skipped SQL test
in pnpm check usually means GROUPS_TEST_URL is missing. Do not paste secrets into a PR.

## What counts as a sample

- scripts/pa-a07.ts runs 20 rounds of eight concurrent accepts against one remaining
  seat using two eligible accounts. There must be one success and seven conflicts.
  Replaying the winning request must leave the member count at two.
- scripts/pa-a07.py measures 20 joins from clicking Accept until the joining
  user sees the group. Every observation must be under 2000 ms.
- It sends point sequences 2, 1 and 2 with different coordinates. The first
  sequence 2 must win. It disconnects the viewer, checks that the map clears,
  stops sharing and reconnects. A stopped marker must stay gone.
- Two Chromium contexts then alternate 20 updates between Garden and East bridge.
  Each timer starts before Send and ends when the receiving marker reaches the
  expected position in the DOM. Sort the 20 times. The 19th is the nearest-rank
  95th percentile and must be below 3000 ms. The app polls every two seconds.
  Keep failed runs and partial samples. Timeouts invalidate a run.

This measures local browser behavior. Repeat on the integrated release with real
Android permission denial, background resume, socket reconnect and a documented
network profile before claiming device acceptance. Record the candidate commit,
CI link, devices, raw timings, sample counts and any failure alongside the demo.

The browser now starts at the sign-in screen. `open_groups(page)` intercepts only
the local Identity request/verify routes, returns explicitly fake credentials,
then opens Groups. This keeps the timing harness independent of an OTP provider.
Groups and Location still use actual local services and synthetic accounts.
The helper runs before either browser starts taking timing samples. It does not
verify real authentication, authorization of the fake token, or production login.

## PA-A08 handoff

Review Nandha's current changes against release. Check that the Identity eligibility
response matches Groups' policy version, failures deny entry, and duplicate invites
cannot add two memberships. Record review links and unresolved issues. For the demo,
show invite decline and acceptance, the final seat race, ownership transfer before
leaving, and member removal using separate test groups. Keep a three-member group
for the map. Demonstrate stop, expiry, access loss and recovery on both clients.

## Local evidence · 20 December 2026

PA-A06 source snapshot corresponding to b5db913 with this test harness.
Linux, Chromium 156, Node 24.22.3, PostgreSQL, two browser contexts on one
host, loopback with no network shaping. Synthetic local identities, Groups
membership RPC and two-second HTTP polling. No real device, live Identity or
socket evidence was collected. These results are a baseline for December 21.

The first harness launch failed before testing because tsx loaded CommonJS.
Wrapping setup in main fixed startup. The first browser trial passed all 20
races, join timing, ordering and offline recovery. An ambiguous Garden selector
stopped the trial before location timing. The rerun targets the button by role.
Samples from the interrupted trial are excluded from the rerun statistics.

Interrupted trial, join visibility in milliseconds

```
n 20 ms [497.23, 323.09, 378.99, 454.96, 348.63, 219.49, 306.77, 444.25, 291.73, 351.49, 379.44, 279.0, 245.82, 564.17, 681.98, 301.67, 347.06, 444.45, 280.34, 220.85] max 681.98 p95 564.17

```

Complete rerun, raw times in milliseconds

```
20 bursts passed. 20 accepts, 140 conflicts, 20 safe retries.
Point ordering passed
Offline clear and reconnect after stop passed
Stop cleared the viewer
Join visibility
n 20 ms [133.3, 141.5, 86.29, 87.34, 89.27, 148.94, 196.15, 214.68, 175.75, 232.12, 132.26, 99.79, 120.08, 101.79, 124.06, 159.93, 130.98, 195.15, 111.81, 204.05] max 232.12 p95 214.68
Browser point visibility
n 20 ms [1173.35, 1944.48, 1935.48, 1923.99, 1940.23, 1912.13, 1985.52, 1989.24, 1941.22, 1974.44, 2028.71, 1953.84, 1944.58, 2145.81, 2002.7, 1985.39, 1943.77, 2048.78, 1925.38, 1947.72] max 2145.81 p95 2048.78
```
