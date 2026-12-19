"""Rebuild the documentation baseline and contracts for service-owned policies.

Run from the repository root. Previous plans move to a named archive once,
so subsequent runs update the active baseline without overwriting history.
"""
from pathlib import Path
import json
import re
import shutil

ROOT = Path("docs v2")
ARCHIVE = ROOT / "archive" / "before-service-owned-policies"
ARCHIVE.mkdir(parents=True, exist_ok=True)
for file in list(ROOT.iterdir()):
    if file.suffix in {".md", ".pdf", ".xlsx", ".html", ".json", ".proto"}:
        target = ARCHIVE / file.name
        if not target.exists():
            shutil.copy2(file, target)

def write(name, text):
    (ROOT / name).write_text(text.strip() + "\n", encoding="utf-8")

def dump(name, data):
    write(name, json.dumps(data, indent=2, ensure_ascii=False))

# Explicit domain payloads prevent a media admin from editing another domain's policy.
domains = {
    "identity": (8101, "Identity", {"registrationAgeMin": "integer", "registrationAgeMax": "integer"}),
    "groups": (8102, "Groups", {"groupMin": "integer", "groupMax": "integer", "joinAgeMin": "integer", "joinAgeMax": "integer"}),
    "location": (8105, "Location", {"enabled": "boolean", "maxShareSeconds": "integer", "pinLifetimeSeconds": "integer"}),
    "media": (8106, "Media", {"enabled": "boolean", "imageMaxBytes": "integer", "groupStorageMaxBytes": "integer"}),
    "calls": (8109, "Calls", {"enabled": "boolean", "callMaxParticipants": "integer", "callMaxSeconds": "integer"}),
    "expenses": (8108, "Expenses", {"enabled": "boolean"}),
    "events": (8110, "Events", {"enabled": "boolean"}),
}
api = json.loads((ARCHIVE / "openapi.json").read_text("utf-8"))
api["info"]["version"] = "2.1.0-draft"
api["info"]["description"] = "APISIX public API. Each feature service owns policy storage, validation, versioning and enforcement."
api["tags"] = [t for t in api["tags"] if t["name"] != "Rules"]
api["paths"] = {p: methods for p, methods in api["paths"].items() if not any(o.get("tags") == ["Rules"] for o in methods.values())}
for name in ["Overrides", "Policy", "Rules", "ScopedRules", "RulesInput"]:
    api["components"]["schemas"].pop(name, None)
for domain, (port, tag, fields) in domains.items():
    schema_name = tag + "Policy"
    properties = {key: {"type": kind} for key, kind in fields.items()}
    for value in properties.values():
        if value["type"] == "integer":
            value["minimum"] = 1
    api["components"]["schemas"][schema_name] = {
        "type": "object", "additionalProperties": False,
        "required": list(properties), "properties": properties,
    }
    view_name = schema_name + "View"
    ref = lambda name: {"$ref": "#/components/schemas/" + name}
    api["components"]["schemas"][view_name] = {
        "type": "object", "additionalProperties": False,
        "required": ["scope", "version", "values"],
        "properties": {"scope": ref("Scope"), "version": {"type": "string"}, "values": ref(schema_name)},
    }
    input_name = schema_name + "Update"
    api["components"]["schemas"][input_name] = {
        "type": "object", "additionalProperties": False,
        "required": ["scope", "expectedVersion", "values", "reason"],
        "properties": {"scope": ref("Scope"), "expectedVersion": {"type": "string"}, "values": ref(schema_name), "reason": {"type": "string", "minLength": 1, "maxLength": 400}},
    }
    policy_path = "/admin/policies/" + domain
    api["paths"][policy_path] = {}
    for method in ["get", "put"]:
        operation = {
            "operationId": ("get" if method == "get" else "update") + schema_name,
            "summary": ("Read" if method == "get" else "Update") + " " + domain + "-owned policy",
            "tags": [tag], "x-upstream-port": port, "x-use-cases": ["UC-08"],
            "security": [{"adminBearer": []}],
            "description": "The owning service checks admin role and scope. Resolve keys by organization, region, then global. Reject invalid ranges and stale versions. Commit policy, audit and outbox together.",
            "responses": {"200": {"description": "Policy at requested scope", "content": {"application/json": {"schema": ref(view_name)}}}},
        }
        for code in [400, 401, 403, 409, 429, 503]:
            operation["responses"][str(code)] = {"$ref": "#/components/responses/Error" + str(code)}
        if method == "get":
            operation["parameters"] = [
                {"name": "scopeType", "in": "query", "required": True, "schema": {"type": "string", "enum": ["global", "region", "organization"]}},
                {"name": "scopeId", "in": "query", "description": "Required for region and organization.", "schema": {"type": "string"}},
            ]
        else:
            operation["requestBody"] = {"required": True, "content": {"application/json": {"schema": ref(input_name)}}}
            operation["parameters"] = [{"$ref": "#/components/parameters/IdempotencyKey"}]
        api["paths"][policy_path][method] = operation
# Keep the fixture gateway usable for the new policy editor before services
# implement these endpoints. Examples use one global scope and synthetic values.
for domain, (port, tag, fields) in domains.items():
    values = {
        key: True if kind == "boolean" else {
            "registrationAgeMin": 18, "registrationAgeMax": 90,
            "groupMin": 2, "groupMax": 12, "joinAgeMin": 18, "joinAgeMax": 90,
            "maxShareSeconds": 900, "pinLifetimeSeconds": 86400,
            "imageMaxBytes": 10000000, "groupStorageMaxBytes": 100000000,
            "callMaxParticipants": 8, "callMaxSeconds": 3600,
        }[key]
        for key, kind in fields.items()
    }
    for method, operation in api["paths"]["/admin/policies/" + domain].items():
        operation["responses"]["200"]["content"]["application/json"]["example"] = {
            "scope": {"type": "global"}, "version": "v2", "values": values,
        }
        if method == "put":
            operation["requestBody"]["content"]["application/json"]["example"] = {
                "scope": {"type": "global"}, "expectedVersion": "v1",
                "values": values, "reason": "Synthetic policy editor example",
            }
dump("openapi.json", api)
proto = (ARCHIVE / "internal.proto").read_text("utf-8")
proto = re.sub(r"service PolicyService \{.*?\}\s*", "", proto, flags=re.S)
proto = re.sub(r"message PolicyRequest \{.*?\}\s*message EffectivePolicy \{.*?\}\s*", "", proto, flags=re.S)
write("internal.proto", proto)
events = json.loads((ARCHIVE / "valkey-events.schema.json").read_text("utf-8"))
pairs = [(s, e) for s, e in zip(events["oneOf"], events["examples"]) if e["source"] != "rules"]
template, example = next((s, e) for s, e in zip(events["oneOf"], events["examples"]) if e["type"] == "policy.changed")
for index, domain in enumerate(domains):
    schema = json.loads(json.dumps(template))
    value = json.loads(json.dumps(example))
    schema["properties"]["source"] = {"const": domain}
    schema["description"] = domain + ".events -> Realtime, audit, affected domain sessions"
    value.update(source=domain, id=f"00000000-0000-4000-8000-{900+index:012}")
    pairs.append((schema, value))
events["oneOf"] = [s for s, e in pairs]
events["examples"] = [e for s, e in pairs]
dump("valkey-events.schema.json", events)

rows = []
def story(owner, key, day, hours, task, details, evidence, dependencies):
    rows.append({"owner": owner, "id": key, "day": day, "hours": hours, "task": task, "details": details, "evidence": evidence, "dependencies": dependencies})

plans = {
 "Nandha": [
 (18,3,"Identity contract and local policy","Implement email OTP contract and registration-age defaults in Identity. Agree verified-contact claims with Pavi.","Expired OTP and invalid age rejected.","Fake mailbox and clock"),
 (18,4,"Sessions and join eligibility","Implement JWT verification, refresh rotation and CheckJoinEligibility. Keep DOB private.","Replay revokes session; age boundaries tested.","Synthetic keys"),
 (19,4,"Event outbox and deduplication","Define stable event IDs, outbox commit and consumer receipts. Recover pending stream messages.","Duplicate event applies once after restart.","Valkey fixture"),
 (19,3,"Realtime tickets and subscriptions","Issue one-use tickets; verify member role before subscribe and replay.","Reused ticket and outsider subscription denied.","Membership RPC fixture"),
 (20,4,"Replay and UI socket client","Implement group cursor, gap recovery and web/mobile subscription helper.","Reconnect reloads expired cursor.","Pavi membership RPC"),
 (20,3,"Revocation and TLS integration","Connect real auth, membership and scoped policy invalidation; review private TLS boundaries.","Removed member stops receiving updates.","Gateway and provider environment"),
 (21,3,"CI and security evidence","Run required checks and review peer PRs; confirm production fixture guards.","CI green and denial cases attached.","Candidate commit"),
 (21,2,"MVP demonstration and handoff","Record candidate digest, findings and remaining release evidence with Niviya.","Signed-off or explicit failed criterion.","All feature owners")],
 "Pavi": [
 (18,3,"Group model and owned policy","Implement group/member/invite migrations and local size and joining-age policy.","Invalid range rejected; unique membership.","Fixtures"),
 (18,4,"Create and invite","Build create/list/member APIs and recipient-bound link/email/phone invites.","Wrong recipient and expired invite denied.","Verified-contact stub"),
 (19,4,"Atomic join and membership gRPC","Lock capacity and accept once; implement CheckMembership.","Two final-seat joins yield one success.","Identity eligibility contract"),
 (19,3,"Group screens and ownership","Build web/mobile group flow, transfer, remove and leave.","Owner transfers before leaving.","Client shells"),
 (20,4,"Location lifecycle and local policy","Persist shares/pins; atomic stop/point TTL; enforce own duration and feature switch.","Late point cannot restart stopped share.","Membership RPC"),
 (20,3,"Web and mobile maps","Connect map snapshot, consent and stop controls to live feed.","Both clients clear revoked point.","Mohan permissions; Nandha socket"),
 (21,3,"Concurrency and latency proof","Test join bursts, offline resume and point ordering; record timings.","N-01 under 2s; N-02 p95 under 3s.","Integrated environment"),
 (21,2,"Review and demo repair","Review Nandha PRs, fix group/location blockers and join demo.","Acceptance evidence linked.","Candidate environment")],
 "Mohan": [
 (18,3,"Mobile shell and login","Wire email OTP signup/login, navigation slots and API configuration.","Valid sign-in opens group list.","Identity fixture"),
 (18,4,"Media schema and owned policy","Implement albums, photos, quotas and media policy table with versioned edits.","Parallel reservations obey group cap.","Object-store adapter"),
 (19,4,"Gateway upload and completion","Implement bounded upload, complete, expiry cleanup and outbox.","Retry produces one job; quota restored.","Private storage"),
 (19,3,"Image worker","Validate byte/pixel limits, remove EXIF and create thumbnails.","Unsafe input stays private.","Photo job fixture"),
 (20,4,"Album and download screens","Build web/mobile picker, upload progress, album and authenticated content access.","Removed user cannot download.","Membership RPC"),
 (20,3,"Android background sharing","Connect permissions, foreground/background adapter and stop to Location.","Permission withdrawal stops collection.","Pavi share API"),
 (21,3,"Image and device evidence","Time 10MB input on stated 4G profile; report preview and full-ready separately.","N-06 result and network profile recorded.","Android device"),
 (21,2,"Review and demo support","Review Pavi PRs, test clean install and fix media/mobile blockers.","Web/mobile photo demo succeeds.","Candidate build")],
 "Niviya": [
 (18,3,"Contract alignment and UI shell","Review distributed policy keys with owners; build web/admin navigation and shared states.","No client dependency on central policy API.","Reviewed domain contracts"),
 (18,4,"Email and invite delivery","Implement notification inbox receipt, retry and mailbox adapter; connect optional SMS provider.","Duplicate event sends once; real-delivery gaps tracked.","Identity and Groups event fixtures"),
 (19,4,"Web sign-in and admin MFA","Build signup, code, refresh/logout and admin second-factor screens.","Member cannot access admin actions.","Identity contract"),
 (19,3,"Domain policy admin UI","Build common editor components calling separate Identity, Groups, Media and Location endpoints.","Each owner can save or fail independently.","Domain policy fixtures"),
 (20,4,"Policy integration and history","Connect actual endpoints, versions, scoped authorization and per-domain history evidence.","Stale edit conflicts; local feature-off tested.","Feature owners implement endpoints"),
 (20,3,"Cross-platform acceptance suite","Exercise all planned screens and success/empty/denied/offline states.","Defects linked to owner and task.","Web and Android"),
 (21,3,"Critical regression and traceability","Run signup, invite, map, album and policy-change smoke; reconcile report.","Every Stage A criterion has result.","Candidate environment"),
 (21,2,"Peer review and final demo","Review Mohan PRs; record 21 Dec 18:00 IST milestone decision.","All gaps explicit with recovery owner.","All owners")],
}
for owner, tasks in plans.items():
    for i, task in enumerate(tasks, 1):
        story(owner, owner[:2].upper() + "-A" + str(i).zfill(2), *task)
dump("source/stage-a-tasks.json", rows)
print("Updated domain contracts and", len(rows), "deadline stories.")

architecture = """
# CircleUp architecture and delivery baseline

## Service ownership and ports

APISIX exposes HTTPS/WSS on 443 and forwards to private feature listeners using mTLS. Each deployable service owns its database, policy validation, policy history and outbox. Each feature owner builds backend, web/mobile screens, migrations, Docker image and tests.

| Service | Owner | HTTPS | Private gRPC | Owned policy |
| --- | --- | --- | --- | --- |
| Identity | Nandha | 8101 | 9101 | Registration ages and account eligibility |
| Groups | Pavi | 8102 | 9102 | Size limits, join ages and group availability |
| Realtime | Nandha | 8104 | — | Ticket lifetime, subscriptions and replay |
| Location | Pavi | 8105 | — | Consent, enabled flag, share duration and pin expiry |
| Media and worker | Mohan | 8106 | — | Image size, format, pixel bounds and group quota |
| Notifications | Niviya | 8107 | — | Delivery retries and recipient preferences |
| Expenses | Mohan | 8108 | — | Currency, exact allocations and feature availability |
| Calls | Nandha | 8109 | 9109 | Participant cap, duration and feature availability |
| Events | Niviya | 8110 | — | Reminder scheduling and feature availability |
| Admin | Niviya | 8111 | — | Moderation scope and audit retention |

Ports 8103 and 9103 are retired from the design. Six APIs plus the Media worker deliver Stage A. Expenses, Calls, Events and full Admin moderation complete Stage B. The starter inventory, gateway mapping and CI matrix now exclude the retired Rules runtime. The owner-specific business policy endpoints are contracts to implement in each service.

## Communication and policy edits

The admin UI calls GET/PUT /v1/admin/policies/{domain} on APISIX. APISIX routes each explicit domain path to its owner. Identity, Groups, Location and Media implement these endpoints in Stage A. Their policies and audits live in their own databases. Region and organization overrides resolve per key before the global fallback. Each owner validates effective ranges, admin scope and expectedVersion before committing policy, audit and outbox in one transaction. Unrelated service policies can be edited independently.

For example, changing maximum image bytes reaches Media directly. Media validates the limit, stores it and enforces it at reservation and upload completion. Lowering quota blocks new reservations until usage fits. An already approved photo remains readable to authorized members. Location stops affected shares when its enabled flag turns off. A failed edit stays visible on the corresponding domain panel and can be retried without repeating successful edits elsewhere.

Groups owns join-age policy and sends age bounds to Identity's CheckJoinEligibility over private mTLS. Identity reads DOB locally and returns a decision tagged with the requested policy version. Groups checks capacity inside its own locked transaction. Media and Location call Groups' CheckMembership before protected actions. Feature owners validate authorization at each request. Suspension and membership events revoke active sockets and shares. gRPC deadlines return an unavailable response if a required decision cannot be obtained.

Each producer uses its own Valkey stream. policy.changed includes the producer identity and revision. Consumers invalidate affected views and reload the owner when authorized. Avoid cross-service database access. Durable PostgreSQL writes include an outbox. Consumers commit deduplication before ACK, reclaim pending messages and dead-letter exhausted retries. Valkey also holds disposable latest points, single-use tickets and replay buffers. Persist durable events separately from evictable cache when deploying.

## Technology and Docker

Node.js 24, strict TypeScript, Fastify, pnpm, PostgreSQL and SQL migrations support the backend. OpenAPI and protobuf define client and private contracts. React powers web/admin and React Native with Expo powers mobile. Valkey Streams handles asynchronous events. Private object storage holds photos. LiveKit and TURN carry encrypted call media. CI uses GitHub Actions, lint, type checks, contracts, tests and image builds.

Each feature folder has one Dockerfile built from the root context and a non-root runtime. Mount the workload key, certificate and CA read-only. Expose its private listener only. Run Media's worker as a separate process/container using the Media image and its own worker command. Add domain-aware readiness, migrations as one-off jobs, graceful shutdown and environment configuration as features are implemented. APISIX management 9180, PostgreSQL 5432, TLS Valkey 6379 and object storage 9000 stay private. Local web/admin use 5173/5174 and fixtures use 17880. DevOps owns infrastructure, certificates, APISIX configuration, deployments and restore drills. The team owns Dockerfiles and CI.

## Security, data and failures

Use email OTP for sign-in and verified phone binding for phone invites. Admin requires MFA and scoped authorization. Store code and token secrets hashed, bound attempts and redact personal information. Keep live coordinates out of audit events and durable history. Strip photo metadata and bound decoded pixels. Ledger amounts use integer minor units with exact sum and net-zero invariants. Design backward-compatible event/schema migrations and record rollback prerequisites.
"""
requirements = """
# CircleUp requirements and acceptance

The original problem statement remains the product scope. Stage A delivers email signup/login, age enforcement, link/email/phone invites, accept/decline, transfer/remove/leave, timed live location, pins, group album, thumbnails/downloads and admin changes to domain policies.

Stage B delivers exact equal/fixed/percentage expense splits, balances, debt simplification, confirmed settlement, web/mobile audio/video calls, ringing/mute/leave, events, RSVP, reminders, group announcements, scoped policies and full user/group/report moderation.

## Server-owned rules

Identity validates registration ages. Groups validates joining ages and min/max size. Location owns time-limited consent and feature switching. Media owns byte, format and storage limits. Calls owns duration and participants. All owners enforce their policies server-side and record scoped admin changes without a new release. Existing members keep membership after a size/age change; future joins use the current policy. A group below minimum is forming. Confirm the cohort with the sponsor before enrolling users.

## Evidence required

Invite/join visible under 2 seconds; location p95 under 3 seconds; calls connect under 5 seconds on typical networks; stable audio with at least 8 participants; exact ledger balances; 10 MB image shared under 5 seconds on a documented 4G profile; 5,000 concurrent users and 500 simultaneous calls. Record sample counts, network conditions and failed results. Measure both preview and full-file readiness for photos and confirm the acceptance endpoint with the sponsor.

Stage A records join/location/photo results and authorization, policy and concurrency tests. Stage B supplies full call, ledger and integrated load results, the threat/security report, deployed web/mobile/admin demo, dashboards, runbooks and measured restore drill with DevOps. A smaller load run stays partial evidence. Dates are fixed targets and every criterion is recorded Pass, Fail or Pending.
"""
usecases = """
# Product journeys and policy ownership

## UC-01 Account

Request email OTP, verify and create an eligible account. Refresh rotates credentials and logout revokes them. Admin completes MFA. Verify a phone only when binding a phone invitation. Identity owns the age policy and signup decision.

## UC-02 Groups

Create a group, invite by link/email/phone, preview and accept or decline. Groups checks verified contact, expiry, local age bounds via Identity and atomic capacity. Transfer before owner departure. Removal triggers membership.changed and loss of active access.

## UC-03 Location

Member grants permission and starts a timed share. Location checks its own policy and current membership. A sequence protects the latest Valkey point. Stop, expiry, feature disable and membership loss prevent later updates. Peers read snapshots and receive authorized WSS updates. Pins expire independently.

## UC-04 Photos

Media reserves quota atomically under its local policy, receives bounded bytes through APISIX and queues processing. Worker validates content, strips metadata and writes variants. Only authorized group members list and download approved images. Rejected or abandoned uploads release reservations.

## UC-05 Expenses

Members create equal/fixed/percentage splits with repeat-safe keys. Minor-unit allocations sum to the total. Suggested settlements preserve net balances. Recipient confirmation changes the ledger once. Expenses owns financial invariants.

## UC-06 Calls

Caller starts the group room and rings members. Calls applies local cap, availability and duration. A short-lived join grant connects the media SDK. Participant can mute/leave; removal and expiry end access. HTTPS signaling passes through APISIX and encrypted media uses SFU/TURN.

## UC-07 Events

Create time/place, RSVP yes/no/maybe and claim durable reminders. Delivery retries deduplicate per occurrence and recipient. An event call invokes StartEventCall with an idempotency key. Event creation can succeed while a later call request fails visibly.

## UC-08 Administration

The separate admin UI shows domain panels. A scoped MFA admin edits Identity, Groups, Location or Media policy through its owning endpoint. Each owner validates range/version and records audit and policy.changed. Full moderation follows in Stage B through Admin commands to owning services.

## UC-09 Live delivery

HTTPS issues a single-use ticket, WSS upgrades through APISIX, and the first authenticate frame consumes the ticket within five seconds. Authorize each subscribe and replay. Client messages authenticate, subscribe and unsubscribe carry ticket or groupId/cursor. Server messages event, resync_required and error include identifiers and coded failures. Reconnect reloads snapshots if history expired. Notifications deduplicates email/push independently.
"""
delivery = """
# Fixed delivery schedule and Agile working agreement

Stage A deadline is Monday 21 December 2026, 18:00 IST. Stage B deadline is provisionally Monday 4 January 2027, 18:00 IST. The supplied 04-01-2026 predates Stage A, so the January year needs confirmation. The completion time is a proposed checkpoint. Weekend work is included in the accelerated estimate and needs each owner's capacity confirmation on 18 December.

## Stage A sprint, 18–21 December

18 December: review contracts and local policies, assign story branches, run fixture demonstrations by 18:00. 19 December: integrate real signup, group membership, invitation and upload by 18:00. 20 December: connect web/Android, live location, approved media and admin policy edits by 18:00. 21 December: finish regression and timings by 13:00, freeze candidate at 15:00, demonstrate at 17:00 and record the milestone at 18:00.

Use a 15-minute daily stand-up at 09:00 IST and a 17:30 integration review. Raise blockers immediately with owner and next check. Review peer PRs during the same working day. One story per developer stays In progress. Mocks unblock initial feature work, while the final acceptance requires actual integrated behavior. Use To do, In progress, In review, Blocked and Done.

Nandha owns Identity, Realtime, shared transport and CI. Pavi owns Groups and Location. Mohan owns Media, worker and mobile shell. Niviya owns web/admin shells, Notifications, cross-domain policy UI and acceptance. Every feature owner supplies policy storage, endpoints, validation and tests for their own domain.

## Stage B sprint 1, 22–28 December

Nandha builds Calls and push/ringing. Pavi hardens membership revocation and group/realtime reliability. Mohan builds expense allocations, balances and settlement APIs. Niviya builds Events and scoped admin/report flows. Integrate a first complete expense/call/event journey by 28 December. Each domain owner adds its local feature switch and policy audit.

## Stage B sprint 2, 29 December–4 January

Complete settlements, reminder retries, room limits and moderation. Rehearse the full cross-platform demo by 1 January. Gather concurrency, security, call and image evidence by 3 January. On 4 January freeze at 13:00, demonstrate at 17:00 and record the milestone at 18:00. Publish actual evidence and unresolved failures, with accountable owners.

## Git, reviews and recovery

Each contributor creates a feature branch from current main, links a GitHub issue to a tracker ID and opens a PR with tests and UI evidence. Pavi reviews Nandha, Mohan reviews Pavi, Niviya reviews Mohan and Nandha reviews Niviya. The reviewer merges after CI and comments are resolved. Nandha coordinates a peer-approved promotion to release. Current private-plan restrictions require the team to follow manual review safeguards where GitHub cannot enforce them. Keep tested tags and image digests. Use revert PRs and the release recovery guide for rollback.

DevOps supplies TLS, gateway routing, stores, staging/deployment, monitoring and backups. The four developers supply code, migrations, images, CI and acceptance scripts. Confirm the environment owner on 18 December. Missing credentials, inadequate capacity or a failed critical test is raised the same day and remains a visible deadline risk.
"""
stage = """
# Stage A execution and acceptance

The active Excel workbook is CircleUp - Stage A - Team and DevOps.xlsx. It contains 32 developer stories and eight Ishwarya-owned operational stories. The PR Review tab maps existing partial work and required follow-up. Each story has work detail, mock/dependency, acceptance evidence, reviewer, estimated hours, start/end estimates, actual date fields, branch/issue/PR and blocker notes. Estimates are planning inputs, with no work marked complete without evidence.

## Working dates

The sprint runs 18–21 December, including Saturday and Sunday. Each developer has 26 estimated task hours before review and unexpected fixes. Confirm availability at kickoff. Each day's first story precedes its second story. Adjust actual timestamps and owner notes as work changes while keeping 21 December as the milestone target.

## Monday acceptance script

1. Nandha signs in on web and Mohan on Android using verified email. Test expired OTP, age bounds, refresh replay and admin MFA.
2. Pavi creates a group, invites by each configured channel, accepts/declines and demonstrates last-seat concurrency, transfer, leave and removal. Record join visibility under two seconds.
3. Share a timed point and pin. Background Android, resume, reconnect and stop. Denied permission, expired share and removed membership clear access. Record device-to-device p95 under three seconds.
4. Upload a 10 MB source, show processing, thumbnail and approved download. Reject unsafe files, exceed quota concurrently and attempt access after removal. Record preview and full-ready timing and network profile.
5. Niviya edits Location's policy in the admin panel. Location updates its own data and active sessions. Old shares stop and new points fail. Change Media's image limit independently and test oversize denial. Test stale-version and wrong-scope edits.
6. Link candidate SHA, CI run, image digests, tests and recording. All four owners and Niviya record Pass, Fail or Pending per criterion at 18:00 IST on 21 December. A failed criterion triggers its named recovery owner and retest plan.

## Immediate implementation checks

Runtime registration and gateway routing now exclude Rules. Implement domain-local policy evaluation and owner-specific handlers, generate clients from the revised contracts and confirm consumers use the three remaining private RPCs. Preserve unrelated gateway/CI work on the current development branch. Service-folder changes and deployed policy behavior still require implementation and verification.
"""
for name, content in [
    ("01-requirements.md", requirements), ("02-use-cases.md", usecases),
    ("03-architecture.md", architecture), ("04-delivery.md", delivery),
    ("05-stage-a.md", stage),
    ("06-task-tracker.md", "# Task tracking\n\nUse [the fixed-deadline Excel tracker](CircleUp%20-%20Stage%20A%20-%20Team%20and%20DevOps.xlsx). It supersedes the previous schedules. Update the actual dates, status and evidence after every review."),
]:
    write(name, content)
write("README.md", """
# CircleUp documentation baseline

Stage A targets 21 December 2026. Stage B targets 4 January 2027 provisionally, correcting the supplied year that predates Stage A. Review the capacity and pending acceptance decisions at kickoff.

Use [Architecture and Delivery Plan](CircleUp%20-%20Microservices%20Architecture%20and%20Delivery%20Plan.pdf), [Stage A Build Plan](CircleUp%20-%20Stage%20A%20Build%20Plan.pdf), [Stage A Excel tracker](CircleUp%20-%20Stage%20A%20-%20Team%20and%20DevOps.xlsx) and [interactive flows](CircleUp%20-%20Flows.html).

Each feature service stores and enforces its own policies. Use openapi.json for domain policy endpoints, internal.proto for three remaining RPCs and valkey-events.schema.json for source-owned events. README files and machine-readable contracts stay in editable source formats. PDFs provide the review pack.

## Generation and verification

Run python "docs v2/source/revise_plan.py" from the repository root to regenerate text/contracts from the archived baseline, then run the documented PDF and Excel builders in source. The baseline archive preserves prior estimates, central-service designs and task status. Archived files are historical.

Code and gateway setup are undergoing separate changes. This revision updates documentation and contracts only. Owners must remove old runtime calls, implement their domain policy tables and endpoints, run consumer tests and demonstrate the complete journey. Updated documentation does not establish deployed feature completion.
""")
# Keep old workbooks available as history while leaving one active schedule.
for file in ROOT.glob("*.xlsx"):
    if file.name not in {"CircleUp - Stage A - 21 Dec 2026.xlsx", "CircleUp - Stage A - Team and DevOps.xlsx"}:
        file.unlink()
