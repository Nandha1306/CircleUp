"""Team and 12-week task plan shared by the architecture PDF, the MVP plan PDF and the task workbook."""

NK, PV, MK, NV = "Nandha Kumar", "Pavitra", "Mohan Kumar", "Niviya"
COL = {NK: "#0f3d5e", PV: "#127c74", MK: "#b26a00", NV: "#6b4fa0"}

PLAN = {
    NK: [
        ("NK-A1", "Repo + service template", "Monorepo, service template (FastAPI, Dockerfile, health checks, config, logging, OTel), shared library circleup-common (errors, outbox, NATS client, rules SDK hooks, log redaction of personal data)", 1, 1, "–", "A new service starts from the template in minutes"),
        ("NK-A2", "Local stack", "Docker Compose with Traefik, PostgreSQL, Valkey, NATS, SeaweedFS and Mailpit; profiles so each person runs only what they need", 1, 1, "–", "Whole stack starts with one command"),
        ("NK-A3", "CI per service", "GitHub Actions: detect changed services, lint, tests, scans, arm64 image build and push to GHCR, SBOM per image, keyless cosign signing; spending limit set to zero", 1, 2, "NK-A1", "Every PR checks only the services it touches"),
        ("NK-A4", "Ingress + auth library", "Traefik routes with priorities, TLS, rate limits, WebSocket proxy, security headers (CSP, HSTS, no framing), CORS allowlist; token check in circleup-common (cached JWKS, deny-list, roles), tested with a test key", 2, 2, "NK-A1", "MVP routes reachable through Traefik; bad tokens refused by every service"),
        ("NK-A5", "identity-service", "Email OTP sign-up and login (SMS adapter built but off), date of birth, country, JWT (RS256) with JWKS, rotating refresh tokens, admin login with TOTP, suspend and sign-out events; same reply whether or not an account exists; consent records", 2, 3, "NK-A4, NK-A6", "Real tokens accepted by every service"),
        ("NK-A6", "notification-service v1", "Email through Brevo free SMTP (Mailpit locally) for OTP and invites; templates, de-duplication, retries; consumes auth.otp_requested and group.member_invited", 1, 3, "–", "OTP and invite emails arrive"),
        ("NK-A7", "Free staging VM", "Oracle Always Free A1 VM, network, firewall rules and bucket created with OpenTofu; k3s, Helm charts for every MVP service, DuckDNS name, Let's Encrypt, SOPS secrets, automatic OS security updates; deploys from CI over Tailscale after a signature check; nightly backups to Object Storage", 3, 4, "NK-A3", "MVP running on the staging VM at zero cost"),
        ("NK-A8", "Threat model draft", "STRIDE threat model for the MVP services, ingress, bus and the VM", 4, 4, "–", "Reviewed by the team"),
        ("NK-B1", "notification-service v2", "Push through FCM (Android) and Web Push (web, including iPhone home-screen app), inbox, preferences, retries, device tokens; APNs and VoIP adapter ready but off until an Apple account is approved", 5, 6, "MK-A2", "Push arrives on Android and web"),
        ("NK-B2", "Security scanning", "SAST, secret, dependency, image and IaC scans in CI", 5, 5, "NK-A3", "Scans block high findings"),
        ("NK-B3", "Observability", "Prometheus, Grafana, Loki, Tempo and GlitchTip on the staging VM with 7-day retention; dashboards per service and per target; alerts by email", 5, 7, "NK-A7", "Dashboards exported to the repository"),
        ("NK-B4", "admin-service + orgs", "Admin commands on users and groups, reports workflow, central audit log fed by every service; organizations and region assignment (/admin/v1/orgs* in identity-service)", 6, 8, "NK-A5, PV-A1", "Admin APIs ready for the portal"),
        ("NK-B5", "Staging upgrades", "All 11 services and LiveKit on the staging VM; resource limits; memory budget measured; LiveKit UDP and TURN ports opened", 7, 9, "NK-A7, PV-B1", "All 11 services on staging within 12 GB"),
        ("NK-B6", "Privacy rights", "Account deletion and data export across services (user.deleted, user.purge_due after 30 days, user.export_requested), profile correction, consent withdrawal, grievance contact; confirmations tracked until every service has answered", 8, 9, "NK-A5, PV-B4, MK-B3, NV-B2", "Deleted account purged and export delivered from every service"),
        ("NK-C1", "Production VM", "Second free VM (another member's own Oracle account) built from the same scripts and charts; deploy with manual approval; backups", 10, 10, "NK-B5", "Production smoke test green"),
        ("NK-C2", "Security testing", "Authenticated ZAP scans, header and CORS checks, cross-service authorization checks, incident tabletop exercise, final threat model, security test report", 10, 11, "all", "No open high or critical findings"),
        ("NK-C3", "Backups + restore drill", "Restore PostgreSQL and SeaweedFS from Object Storage onto a fresh VM; record recovery time and data loss", 11, 11, "NK-C1", "Measured recovery time recorded"),
        ("NK-C4", "Runbooks", "Runbooks for every alert and for ingress, bus, database, VM loss, free-tier reclamation, and a security incident and breach-notice runbook", 11, 12, "NK-B3", "Each alert links to a runbook"),
        ("NK-C5", "Go-live + demo", "Production go-live; admin part of the live demo", 12, 12, "all", "Two clean rehearsals"),
    ],
    PV: [
        ("PV-A1", "group-service", "Groups, invites by link, phone and email (never revealing whether an account exists), accept, decline, remove, leave, transfer ownership; size and age rules with a row lock; membership API and events", 1, 3, "NK-A1, NV-A3, NK-A5", "50 concurrent joins never exceed the maximum"),
        ("PV-A2", "realtime-gateway", "WebSocket ticket auth, the packages/realtime client, subscriptions from membership events, sequencer (one per group, works across replicas), replay buffer and resync", 2, 3, "PV-A1, NK-A5", "Member joined visible in under 2 s"),
        ("PV-A3", "Group screens", "Group list, create, invite, accept, members, remove, leave on web and mobile", 2, 4, "NV-A2, MK-A1", "Two-user flow works web to mobile"),
        ("PV-A4", "location-service", "Share sessions, ingestion over NATS (queue group) and HTTPS, Valkey TTLs, expiry and stop, one-time pins, latency metric; side effects when location is switched off or a member is removed", 3, 4, "PV-A2, NV-A3", "p95 under 3 s on staging; switching off stops shares within 5 s"),
        ("PV-A5", "Location screens", "Share with duration, banner and stop, MapLibre map with OpenFreeMap tiles, pins, on web and mobile (app in the foreground)", 3, 4, "PV-A4", "Web map follows a phone"),
        ("PV-B1", "LiveKit", "LiveKit and TURN in Compose and on the staging VM (UDP ports, TURN/TLS on 443 through Traefik); signed webhooks; LiveKit Cloud free plan as fallback", 5, 5, "NK-A7", "Call through TURN works"),
        ("PV-B2", "call-service", "Rooms, tokens, participant and duration limits, ringing timeout, missed calls, webhooks, events", 5, 7, "PV-B1, NV-A3", "All call limits enforced in tests"),
        ("PV-B3", "Call screens", "Web call UI with LiveKit components; Android call UI with ConnectionService and full-screen ringing; iOS CallKit and VoIP only if an Apple account is approved (with Nandha Kumar)", 6, 9, "NK-B1", "Android rings on the lock screen; connects under 5 s"),
        ("PV-B4", "Call side effects + deletion", "Feature off warns and ends calls; removed member leaves the call; user.deleted, user.purge_due and user.export_requested handlers in group, location and call", 8, 8, "NV-B3, PV-B2", "Visible within 5 s; deletion confirmed"),
        ("PV-B5", "Realtime hardening", "Connection caps, slow-consumer handling, two gateway replicas, per-replica capacity measured", 9, 9, "PV-A2", "Cap and slow-consumer tests pass"),
        ("PV-C1", "Load tests", "k6 for API, WebSockets, location and join bursts; lk load-test for calls; on staging at reduced scale with a capacity model for the full load; full scale only if a paid environment is approved", 10, 11, "NK-C1", "Every scenario run; capacity model done"),
        ("PV-C2", "Tuning", "Performance fixes across services from load-test results (with each owner)", 11, 11, "PV-C1", "Targets met in the re-run"),
        ("PV-C3", "Resilience tests", "Kill pods, restart NATS, PostgreSQL and Valkey, reboot the VM; measure recovery", 11, 11, "NK-B5", "No data loss; recovery times recorded"),
        ("PV-C4", "Load-test report", "Measured numbers against every performance target, with the capacity model", 12, 12, "PV-C1", "Report published"),
        ("PV-C5", "Demo part", "Explains realtime, location and calls in the live demo; presents the load-test report", 12, 12, "PV-C4", "Two clean rehearsals"),
    ],
    MK: [
        ("MK-A1", "Mobile app shell", "Expo development build, navigation, TanStack Query, config provider, deep links, generated API clients and mock servers for every contract; Android builds locally and on the EAS free plan", 1, 2, "–", "APK installs on Android test devices"),
        ("MK-A2", "Push setup", "FCM project, Android app links, Web Push (VAPID) keys; Apple account, APNs and VoIP keys only if approved", 1, 1, "–", "A test push reaches an Android device"),
        ("MK-A3", "media-service", "Presigned single-PUT uploads to SeaweedFS, quota reservation, preview-complete and complete, default album, signed downloads; media-worker as a JetStream consumer for checks (pixel and size limits before decoding), EXIF removal and thumbnails", 2, 3, "NK-A1, PV-A1", "Quota race test passes"),
        ("MK-A4", "Photo screens", "Picker and camera, re-encoding, preview-first upload with progress, album grid, full view, download on web and mobile", 3, 4, "MK-A3", "A 10 MB photo is shared in under 5 s on test 4G"),
        ("MK-A5", "MVP mobile build", "Signed APK of the MVP for testers; Google Play internal testing only if the account is approved", 4, 4, "all A tasks", "Testers install the MVP"),
        ("MK-A6", "Background location", "Android foreground service with a visible notification, posting points over HTTPS; iOS background mode coded, tested once an Apple account exists", 3, 4, "PV-A4", "Sharing continues with the app in the background"),
        ("MK-A7", "Mobile auth screens", "Sign-up with the consent notice, email code, date of birth, country; session handling with tokens in Keychain/Keystore", 3, 3, "NK-A5", "Sign in works on Android"),
        ("MK-B1", "expense-service", "Three split types, ledger, balances, simplified debts, settlements, versions, idempotency; property-based tests", 5, 7, "PV-A1", "Property tests green; shares always add up"),
        ("MK-B2", "Expense screens", "Add expense with live split preview, balances, simplified debts, settle up on web and mobile", 6, 8, "MK-B1", "Totals match the server in every case"),
        ("MK-B3", "media v2 + deletion", "Custom albums, deleting photos, storage use shown; user.deleted, user.purge_due and user.export_requested handlers in media and expense", 8, 8, "MK-A3", "Quota freed on delete; deletion confirmed"),
        ("MK-B4", "Inbox + reports UI", "Notification inbox and preferences; report a user, group or photo on web and mobile", 8, 9, "NK-B1, NK-B4", "A report reaches the admin queue"),
        ("MK-C1", "Mobile E2E", "Maestro flows for every feature, including push, missed calls and event reminders", 10, 10, "–", "Run in CI on an emulator"),
        ("MK-C2", "Device performance", "Real-device checks: 4G upload timing, background location, battery tuning (interval and distance filter), low-end Android", 10, 11, "–", "Timings recorded for the reports"),
        ("MK-C3", "Ledger verification", "Nightly ledger invariant job and the expense accuracy evidence", 10, 10, "MK-B1", "Invariant violations at 0"),
        ("MK-C4", "Release + demo", "Final build on the demo phone; drives the mobile side of the live demo", 11, 12, "–", "Two clean rehearsals"),
    ],
    NV: [
        ("NV-A1", "MVP requirements", "Stories with acceptance criteria for the MVP, rules catalog, decisions on open assumptions (including A-04 on under-18 users)", 1, 2, "–", "Reviewed by the team"),
        ("NV-A2", "Web + admin shells", "Web app shell as an installable PWA (Vite, routing, layout, design tokens, config provider) and admin portal shell (Ant Design, admin login)", 1, 2, "–", "Both apps deploy to staging"),
        ("NV-A3", "rules-service", "Rules catalog with every key seeded (including call keys), platform values, /v1/config, admin APIs, audit, rules.changed events; rules SDK for other services", 2, 3, "NK-A1", "A change reaches every service in under 5 s"),
        ("NV-A4", "Admin rules screens", "View and edit rules with validation, history of changes", 3, 4, "NV-A3", "Admin change blocks an invite live"),
        ("NV-A5", "Traceability + MVP acceptance", "Traceability matrix v1; acceptance run of the MVP on staging", 4, 4, "all A tasks", "MVP accepted or defects logged"),
        ("NV-A6", "Web auth screens", "Sign-up with the consent notice, email code, date of birth, country; session handling with the HttpOnly refresh cookie", 3, 3, "NK-A5", "Sign in works on web"),
        ("NV-B1", "Stage B requirements", "Stories for Stage B features; privacy and safety scenarios; privacy notice text", 5, 5, "–", "Reviewed by the team"),
        ("NV-B2", "event-service", "Events, RSVP, reminders through a job table and the outbox (delivered once), event call through call-service, notify everyone; deletion and export handlers", 5, 7, "PV-B2, NK-B1", "Each reminder delivered once, even after restarts"),
        ("NV-B3", "rules-service v2", "Region and organization scopes, impact preview, scheduled changes, restore", 6, 7, "NV-A3", "Scoped rules resolve correctly"),
        ("NV-B4", "Event screens", "Create with a place, RSVP, reminders, event call and notify on web and mobile", 6, 8, "NV-B2", "Two-user event flow works"),
        ("NV-B5", "Admin portal pages", "Users, groups, organizations, reports queue, audit log, scoped rules editor with impact preview", 7, 9, "NK-B4, NV-B3", "Admin flows work end to end"),
        ("NV-C1", "Web E2E", "Playwright suites: two-user flows, admin rule changes, notifications and reminders; accessibility and browser checks", 10, 10, "–", "Run on every merge"),
        ("NV-C2", "UAT + sign-off", "User acceptance testing on staging, defect log, sign-off report", 10, 11, "all", "Sign-off report issued"),
        ("NV-C3", "Traceability final", "Every requirement linked to its tests and evidence", 11, 11, "–", "No requirement without evidence"),
        ("NV-C4", "Demo script + guides", "Demo script, member and admin guides; drives the web side of the live demo", 12, 12, "–", "Two clean rehearsals"),
    ],
}


# ---------------------------------------------------------------- MVP (Stage A) stories
# (story id, title, type, points, week, works against until ready, done when, security)
# Owner = owner of the task in the ID prefix. Points: 1, 2, 3, 5 (about half a day per point).
PREFIX = {"NK": NK, "PV": PV, "MK": MK, "NV": NV}
FOCUS = {
    NK: "Platform, security and identity",
    PV: "Backend and realtime",
    MK: "Mobile and media",
    NV: "Requirements, web and admin",
}
FOCUS_DETAIL = {
    NK: "Repository, service template, shared library, CI/CD, ingress, identity and sign-in, email, free staging VM, threat model",
    PV: "group-service, realtime-gateway, location-service, and their screens on web and mobile",
    MK: "Mobile app shell and sign-in screens, API clients and mock servers, media-service and photo screens, background location, the MVP APK",
    NV: "Stories and rules catalog, color palette, web and admin shells and web sign-in screens, rules-service and rule screens, acceptance",
}

MVP = [
    # Nandha Kumar
    ("NK-A1.1", "Monorepo skeleton: folders, pnpm + Turborepo, uv workspace, CODEOWNERS, issue and PR templates, labels, branch protection, GitHub Projects board", "Platform", 3, 1, "–", "main is protected; a PR needs green CI and one approval; the board has Backlog, Ready, In progress, In review, Done", False),
    ("NK-A1.2", "Service template: FastAPI, /healthz and /readyz, config from environment, arm64 Dockerfile, Alembic, graceful shutdown; make new-service", "Backend", 3, 1, "–", "A new service runs in Compose within 10 minutes of starting", False),
    ("NK-A1.3", "circleup-common v0: error format, outbox, NATS client, OTel, logging with personal-data redaction, auth interface and test-token helper", "Security", 3, 1, "–", "Any service can test protected routes with test tokens; the log-leak test passes", True),
    ("NK-A2.1", "Docker Compose with profiles: Traefik, PostgreSQL, Valkey, NATS, SeaweedFS, Mailpit; seed script", "Platform", 3, 1, "–", "make up starts the stack in one command on every laptop", False),
    ("NK-A5.1", "identity contract: OpenAPI plus user.*, session.revoked and auth.otp_requested event schemas", "Backend", 1, 1, "–", "Merged in contracts/ by the Friday freeze", False),
    ("NK-A3.1", "CI per service: path filters, lint, unit and contract tests, check that every PR links an issue", "Platform", 3, 2, "–", "A PR runs checks only for the services it touches", False),
    ("NK-A3.2", "Supply chain: arm64 build to GHCR, Trivy (image, IaC, SBOM), cosign keyless signing, gitleaks, Semgrep", "Security", 3, 2, "–", "Every merged image is signed and has an SBOM; high findings block the merge", True),
    ("NK-A4.1", "Traefik: routes with priorities, TLS, rate limits, WebSocket proxy", "Platform", 2, 2, "–", "Every MVP route is reachable through Traefik locally", False),
    ("NK-A4.2", "Security headers (CSP, HSTS, frame-ancestors, nosniff, Referrer-Policy) and a CORS allowlist", "Security", 2, 2, "–", "Header check passes; a foreign origin is refused", True),
    ("NK-A4.3", "Token verification in circleup-common: JWKS cache, expiry, audience, roles, Valkey deny-list", "Security", 3, 2, "Test signing key", "Bad, expired and revoked tokens are refused by every service", True),
    ("NK-A5.2", "Email code sign-up and login: 6 digits, 5 minutes, 5 attempts, rate limits; same reply whether or not the account exists", "Security", 3, 3, "Mailpit", "Account-probing test passes", True),
    ("NK-A5.3", "Tokens: RS256 JWT and JWKS, refresh rotation with reuse detection, HttpOnly SameSite=Strict cookie on web", "Security", 5, 3, "–", "Reuse of an old refresh token ends the session family", True),
    ("NK-A6.1", "notification-service v1: Brevo SMTP (Mailpit locally), OTP and invite templates, de-duplication, retries", "Backend", 3, 3, "Fake auth.otp_requested and group.member_invited events", "OTP and invite emails arrive once each", False),
    ("NK-A7.1", "OpenTofu: Oracle VM, network, firewall rules and backup bucket; CI check that allows only Always Free shapes", "Security", 3, 3, "–", "tofu plan is reviewed in a PR; a paid shape fails CI", True),
    ("NK-A7.2", "VM setup: cloud-init, k3s, automatic OS security updates, Tailscale, DuckDNS, Let's Encrypt", "Platform", 3, 3, "–", "Staging VM reachable over HTTPS; SSH only over Tailscale", True),
    ("NK-A5.4", "Profile: date of birth, country, registration age rule, consent record with notice version", "Backend", 3, 4, "Rules SDK defaults file", "Under-age sign-up refused with RULE_AGE", False),
    ("NK-A5.5", "Admin login with password and TOTP; suspend and sign-out events", "Security", 3, 4, "–", "Suspended user refused by every service within seconds", True),
    ("NK-A7.3", "Helm shared chart and values per MVP service; SOPS secrets; CI deploy that verifies the cosign signature", "Platform", 5, 4, "–", "Every MVP service runs on staging; an unsigned image is refused", True),
    ("NK-A7.4", "Nightly encrypted backups (age) to Oracle Object Storage", "Platform", 2, 4, "–", "A backup exists and a test restore works", False),
    ("NK-A8.1", "STRIDE threat model draft and MVP security checklist", "Security", 2, 4, "–", "Reviewed by the team; open items raised as issues", True),
    # Pavitra
    ("PV-A1.1", "group contract: OpenAPI plus group.* event schemas", "Backend", 2, 1, "–", "Merged in contracts/ by the Friday freeze", False),
    ("PV-A2.1", "Realtime protocol: WebSocket message types, ticket, sequence numbers, resync", "Backend", 1, 1, "–", "Merged in contracts/ by the Friday freeze", False),
    ("PV-A4.1", "location contract: OpenAPI, loc.* subjects and location.* event schemas", "Backend", 1, 1, "–", "Merged in contracts/ by the Friday freeze", False),
    ("PV-A1.2", "Group rules as plain code with unit tests: membership state machine, size and age checks, ownership", "Backend", 3, 1, "–", "Unit tests cover every state change", False),
    ("PV-A2.4", "packages/realtime: WebSocket client with ticket, reconnect, sequence check and resync", "Web", 3, 1, "Mock WebSocket server", "Client resyncs after a forced disconnect in tests", False),
    ("PV-A1.3", "group-service database, migrations; create, list and view groups", "Backend", 3, 2, "Test tokens", "API matches the contract (Schemathesis)", False),
    ("PV-A1.4", "Invites: link token stored hashed, expiry, maximum uses, revoke; email and phone invites that always answer \"Invite sent\"; limit per inviter", "Security", 5, 2, "Test tokens", "Invites never reveal whether an account exists", True),
    ("PV-A1.5", "Accept and decline in one transaction with a row lock; size and age rules from the rules SDK", "Backend", 5, 2, "Rules SDK defaults file", "50 concurrent accepts never exceed the maximum", False),
    ("PV-A3.1", "Web group screens: list, create, invite, accept, members, remove, leave", "Web", 5, 2, "group-service (own); web shell", "All four screen states pass on every screen", False),
    ("PV-A1.6", "Remove, leave, transfer ownership; group.* events through the outbox; membership API", "Backend", 3, 3, "–", "Events match their schemas; membership API used by media", False),
    ("PV-A2.2", "realtime-gateway: ticket endpoint, connect, subscriptions from membership events", "Backend", 3, 3, "Fake group events", "Only members receive a group's events", False),
    ("PV-A2.3", "Sequencer and replay buffer per group, working across replicas", "Backend", 5, 3, "Fake group events", "Member joined visible in under 2 s; no gaps after reconnect", False),
    ("PV-A4.2", "location-service: share sessions, ingestion through a NATS queue group and HTTPS, Valkey time-to-live, stop and expiry", "Backend", 5, 3, "–", "p95 under 3 s locally; no point stored in PostgreSQL", False),
    ("PV-A3.2", "Mobile group screens with deep-link invite accept", "Mobile", 5, 4, "Mobile shell", "All four screen states pass; invite link opens the app", False),
    ("PV-A4.3", "One-time pins (24 h); stop shares when location is switched off or a member leaves; latency metric", "Backend", 3, 4, "–", "Switching off stops shares within 5 s", False),
    ("PV-A5.1", "Web map: MapLibre with OpenFreeMap, share with duration, banner and stop, pins", "Web", 3, 4, "–", "Web map follows a phone; four states pass", False),
    ("PV-A5.2", "Mobile map and sharing in the foreground", "Mobile", 3, 4, "–", "Four states pass", False),
    # Mohan Kumar
    ("MK-A1.1", "Expo development build, expo-router navigation, TanStack Query, session store slot", "Mobile", 3, 1, "–", "Development APK installs on test phones", False),
    ("MK-A1.4", "packages/api-client generated from every OpenAPI file; Prism mock server per service; fake-event publisher", "Platform", 3, 1, "Whatever is in contracts/", "Any screen can run against a mock of any service", False),
    ("MK-A1.3", "Mobile state components: loading, empty, error with retry, offline banner", "Mobile", 2, 1, "–", "Used by every mobile screen", False),
    ("MK-A2.1", "FCM project, Android app links, Web Push (VAPID) keys", "Platform", 2, 1, "–", "A test push reaches an Android phone", False),
    ("MK-A3.1", "media contract: OpenAPI plus photo.* event schemas", "Backend", 1, 1, "–", "Merged in contracts/ by the Friday freeze", False),
    ("MK-A1.2", "Mobile shell wiring: color tokens, config provider, deep links, permissions on demand", "Mobile", 3, 2, "Color tokens; config mock", "No raw color values in mobile code", False),
    ("MK-A3.2", "Upload start: quota reservation, presigned single PUT for preview and original (multipart above 8 MB)", "Backend", 5, 2, "Test tokens; membership from fake events", "Quota race test passes", False),
    ("MK-A3.3", "preview-complete and complete, default album, 5-minute signed downloads, PHOTO_PROCESSING", "Backend", 3, 2, "–", "Original locked until photo.ready", False),
    ("MK-A3.4", "media-worker: real file type, pixel and decoded-size limits before decoding, EXIF removal, thumbnails", "Security", 5, 2, "–", "Image-bomb and GPS-EXIF tests pass", True),
    ("MK-A7.1", "Mobile sign-in screens: email code, date of birth, country, consent notice; tokens in Keychain/Keystore", "Mobile", 3, 3, "identity mock", "Four states pass; no token in plain storage", True),
    ("MK-A4.1", "Mobile photo upload: picker and camera, re-encode to 2560 px, preview first, progress", "Mobile", 5, 3, "–", "Preview visible to others in about a second", False),
    ("MK-A6.1", "Android background location: foreground service with notification, points over HTTPS", "Mobile", 5, 3, "location mock", "Sharing continues with the app in the background", False),
    ("MK-A4.2", "Web photo upload (re-encode in the browser) and album grid", "Web", 5, 4, "–", "Four states pass on web", False),
    ("MK-A4.3", "Mobile album, full view and download", "Mobile", 3, 4, "–", "Four states pass on mobile", False),
    ("MK-A4.4", "Timing test: 10 MB photo shared in under 5 s on throttled 4G", "Test", 2, 4, "–", "Timings recorded for N-06", False),
    ("MK-A5.1", "Signed release APK of the MVP and a tester install guide", "Mobile", 2, 4, "–", "Testers install the MVP", False),
    # Niviya
    ("NV-A1.1", "MVP stories with acceptance criteria, raised as GitHub issues and listed in the workbook", "Docs", 3, 1, "–", "Every MVP story has an issue, points and an owner", False),
    ("NV-A2.1", "packages/ui-tokens: color palette, type and spacing scales; lint rule against raw color values", "Web", 3, 1, "–", "Web, admin and mobile import the same tokens", False),
    ("NV-A2.2", "Web PWA shell: Vite, routing, layout, session slot, config provider, service worker", "Web", 5, 1, "–", "Shell deploys and installs as a PWA", False),
    ("NV-A3.1", "rules contract: OpenAPI, /v1/config schema, rules.changed schema; rules SDK interface with a defaults file", "Backend", 2, 1, "–", "Other services read rules from the defaults file", False),
    ("NV-A1.2", "Rules catalog and decision log for open assumptions (including A-04, users under 18)", "Docs", 2, 2, "–", "Decisions recorded and shared", False),
    ("NV-A2.3", "Admin portal shell: Ant Design themed from the tokens, admin login screen", "Web", 3, 2, "identity mock", "Admin shell runs with the palette", False),
    ("NV-A2.4", "Web state components: loading, empty, error with retry, offline and server-down banner", "Web", 2, 2, "–", "Used by every web screen", False),
    ("NV-A3.2", "rules-service: every key seeded, platform values, validation (min ≤ max), version history, audit", "Backend", 5, 2, "Test tokens", "Invalid values refused; every change audited", False),
    ("NV-A3.3", "/v1/config and rules.changed events; config.updated to apps with 0-2 s jitter", "Backend", 3, 3, "–", "A change reaches every service in under 5 s", False),
    ("NV-A3.4", "Rules SDK: cache, drop on rules.changed, 60 s refetch, defaults-file fallback", "Backend", 3, 3, "–", "Services keep working if rules-service is down", False),
    ("NV-A6.1", "Web sign-in screens: email code, date of birth, country, consent notice", "Web", 3, 3, "identity mock", "Four states pass; refresh token only in the cookie", True),
    ("NV-A4.1", "Admin rules screens: list, edit with validation, history", "Web", 5, 3, "–", "Four states pass; admin change blocks an invite live", False),
    ("NV-A5.1", "Traceability matrix v1 for the MVP", "Docs", 2, 4, "–", "Every MVP requirement linked to a story and a test", False),
    ("NV-A5.2", "MVP acceptance on staging: run every story's criteria and the four-state check on every screen", "Test", 3, 4, "Staging", "MVP accepted or defects raised as issues", False),
    ("NV-A5.3", "Web end-to-end smoke test (Playwright) of the MVP flow", "Test", 3, 4, "Staging", "Runs on every merge to main", False),
]

# Stage A task windows follow their stories, so every document agrees.
_weeks = {}
for _sid, *_rest in MVP:
    _t = _sid.split(".")[0]
    _weeks.setdefault(_t, []).append(_rest[3])
for _n, _tasks in PLAN.items():
    for _i, _t in enumerate(_tasks):
        if _t[0] in _weeks:
            _w = _weeks[_t[0]]
            _tasks[_i] = (_t[0], _t[1], _t[2], min(_w), max(_w), _t[5], _t[6])
assert set(_weeks) == {t[0] for v in PLAN.values() for t in v if "-A" in t[0]}, "every Stage A task needs stories"


def owner(story_id):
    return PREFIX[story_id[:2]]


# Screens and the checks each must pass (data, empty, error, server down, palette)
SCREENS = [
    # (screen, platform, story, stage)
    ("Sign in: email and code", "Web", "NV-A6.1", "A"), ("Sign up: date of birth, country, consent", "Web", "NV-A6.1", "A"),
    ("Sign in: email and code", "Mobile", "MK-A7.1", "A"), ("Sign up: date of birth, country, consent", "Mobile", "MK-A7.1", "A"),
    ("Group list", "Web", "PV-A3.1", "A"), ("Create group", "Web", "PV-A3.1", "A"), ("Group members", "Web", "PV-A3.1", "A"),
    ("Invite (link, email, phone)", "Web", "PV-A3.1", "A"), ("Accept or decline invite", "Web", "PV-A3.1", "A"),
    ("Group list", "Mobile", "PV-A3.2", "A"), ("Create group", "Mobile", "PV-A3.2", "A"), ("Group members", "Mobile", "PV-A3.2", "A"),
    ("Invite (link, email, phone)", "Mobile", "PV-A3.2", "A"), ("Accept or decline invite", "Mobile", "PV-A3.2", "A"),
    ("Map with live shares and pins", "Web", "PV-A5.1", "A"), ("Start or stop a share", "Web", "PV-A5.1", "A"),
    ("Map with live shares and pins", "Mobile", "PV-A5.2", "A"), ("Start or stop a share", "Mobile", "PV-A5.2", "A"),
    ("Background location permission", "Mobile", "MK-A6.1", "A"),
    ("Album grid", "Web", "MK-A4.2", "A"), ("Upload with progress", "Web", "MK-A4.2", "A"),
    ("Album grid", "Mobile", "MK-A4.3", "A"), ("Photo full view and download", "Mobile", "MK-A4.3", "A"), ("Upload with progress", "Mobile", "MK-A4.1", "A"),
    ("Admin login", "Admin", "NV-A2.3", "A"), ("Rules list", "Admin", "NV-A4.1", "A"), ("Edit rule", "Admin", "NV-A4.1", "A"), ("Rule history", "Admin", "NV-A4.1", "A"),
    ("Expenses list and balances", "Web + Mobile", "MK-B2", "B"), ("Add expense with split preview", "Web + Mobile", "MK-B2", "B"), ("Settle up", "Web + Mobile", "MK-B2", "B"),
    ("Incoming call and call screen", "Web + Mobile", "PV-B3", "B"), ("Events list and event detail with RSVP", "Web + Mobile", "NV-B4", "B"),
    ("Notification inbox and preferences", "Web + Mobile", "MK-B4", "B"), ("Report a user, group or photo", "Web + Mobile", "MK-B4", "B"),
    ("Privacy: download my data, delete account, grievance contact", "Web + Mobile", "NK-B6", "B"),
    ("Users, groups, organizations", "Admin", "NV-B5", "B"), ("Reports queue and audit log", "Admin", "NV-B5", "B"), ("Scoped rules with impact preview", "Admin", "NV-B5", "B"),
]

UI_STATES = [
    ("With data", "Real-looking data, including long names, many items and large numbers; nothing overflows or overlaps"),
    ("Empty (0 data)", "A friendly message that says what to do next, with the main action button; never a blank area"),
    ("App error", "A plain message (from the error code), a Retry button, and the rest of the screen still usable; never a raw error or stack trace"),
    ("Server down / offline", "Cached data shown where possible, an offline or \"can't reach CircleUp\" banner, automatic retry with back-off; actions disabled or queued"),
    ("Same palette", "Only colors from packages/ui-tokens; spacing and type from the scales; the same component for the same job on every screen"),
]

PALETTE = [
    # (token, hex, use)
    ("primary", "#1D5FD1", "Buttons, links, active tab"),
    ("primary-soft", "#E8F0FC", "Selected rows, soft backgrounds"),
    ("live", "#0F8A7A", "Live location, online, call in progress"),
    ("success", "#1E7F3C", "Saved, settled, accepted"),
    ("warning", "#A65F00", "Expiring share, storage nearly full"),
    ("danger", "#C02639", "Errors, remove, leave, end call"),
    ("text", "#1B2430", "Main text"),
    ("text-muted", "#5B6675", "Secondary text, captions"),
    ("border", "#D9DEE5", "Dividers, input borders"),
    ("surface", "#FFFFFF", "Cards, sheets, dialogs"),
    ("background", "#F5F7FA", "Page background"),
]

SECURITY_FEATURES = [
    # (feature, what it protects, where, stage)
    ("Token check in every service, not only at the ingress", "A request that skips the ingress is still refused", "NK-A4.3", "A"),
    ("Instant sign-out and suspension (deny-list)", "A stolen or suspended session stops working at once, not after 15 minutes", "NK-A4.3, NK-A5.5", "A"),
    ("Refresh-token rotation with reuse detection", "A stolen refresh token ends the whole session family", "NK-A5.3", "A"),
    ("No account probing", "Sign-in and invites never reveal whether an email or phone has an account", "NK-A5.2, PV-A1.4", "A"),
    ("Browser security headers and CORS allowlist", "Blocks script injection, clickjacking and cross-site requests", "NK-A4.2", "A"),
    ("HttpOnly, SameSite=Strict refresh cookie; Keychain/Keystore on mobile", "Tokens cannot be read by scripts or other apps", "NK-A5.3, MK-A7.1, NV-A6.1", "A"),
    ("Admin sign-in with TOTP", "A leaked admin password alone is not enough", "NK-A5.5", "A"),
    ("Rules enforced on the server every time", "A modified app cannot skip age or size limits", "PV-A1.5, NV-A3.4", "A"),
    ("Non-members get 404", "Group IDs cannot be probed", "PV-A1.3", "A"),
    ("Private photo storage, 5-minute signed links, original locked until checked", "Photos cannot be listed or hot-linked; unchecked files are never served", "MK-A3.3", "A"),
    ("GPS removed from photos on the phone and the server", "Photos do not leak where they were taken", "MK-A4.1, MK-A3.4", "A"),
    ("Image-bomb limits", "One crafted image cannot exhaust the server's memory", "MK-A3.4", "A"),
    ("Location privacy: opt-in, time-limited, no history, no admin view", "Location cannot be used for tracking", "PV-A4.2", "A"),
    ("Personal data redacted from logs", "Emails, phones, codes, tokens and coordinates never reach logs", "NK-A1.3", "A"),
    ("Signed images with SBOMs; only verified images deployed", "A tampered image cannot reach the server", "NK-A3.2, NK-A7.3", "A"),
    ("Secret scanning, code scanning, dependency and image scanning in CI", "Leaked keys and known vulnerabilities are caught before merge", "NK-A3.2", "A"),
    ("Infrastructure as code with a free-shape check", "No hand-made changes; no accidental paid resources", "NK-A7.1", "A"),
    ("SSH and cluster API only over Tailscale; automatic OS security updates", "Nothing administrative is open to the internet; the VM stays patched", "NK-A7.2", "A"),
    ("Encrypted secrets (SOPS) and encrypted nightly backups", "No plain-text secrets in Git; backups are useless if stolen", "NK-A7.3, NK-A7.4", "A"),
    ("Threat model (STRIDE)", "Risks are listed with a fix and an owner", "NK-A8.1", "A"),
    ("Privacy rights: data export, correction, deletion, grievance contact", "Meets the DPDP Act 2023 and Rules 2025", "NK-B6", "B"),
    ("Incident response with DPDP breach notice (Board within 72 hours)", "A breach is contained and reported on time", "NK-C4, NK-C2", "C"),
    ("Security testing: authenticated ZAP scan, authorization tests, security test report", "Evidence for the security targets", "NK-C2", "C"),
]
