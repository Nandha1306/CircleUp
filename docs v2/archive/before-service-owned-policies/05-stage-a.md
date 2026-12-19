# Stage A implementation plan

## 1. The week-four demonstration

One person on the web invites another on Android. Both see the same group. The mobile member shares a timed location and a photo. The web member sees the point, opens the thumbnail and downloads the approved photo. An admin disables location while both clients are open. The point disappears and the next location write fails.

**Scope.** Deliver seven application services: Identity, Groups, Rules, Realtime, Location, Media and Notifications. The media worker shares Media's ownership and database. Notifications delivers OTP and invitation messages in this stage. Develop the expense calculation engine independently in Sprint 1. Its public API, balances and settlement journey arrive in Stage B alongside calls, events and full moderation.

**Timebox.** Two ten-working-day sprints. Day numbers are relative to kickoff. Each student owns a vertical slice, including UI and tests. Keep one implementation issue per student in progress. At planning, split anything estimated above two working days. Use days 9–10 and 18–20 for integration, fixes and review.

**Start on day one.** Niviya walks the team through F-ID, F-GRP, F-LOC, F-MED, the rules portion of F-ADM and the email/socket portion of F-RT. Review UC-01 through UC-04 and the applicable parts of UC-08/09. Write the observable result and a denial case on each issue. Confirm the age cohort, 10 MB photo timing endpoint and SMS provider with the project sponsor. Record unresolved choices and who can decide them.

**Contract review on day two.** Each provider and one consumer approve their slice of openapi.json and internal.proto. Agree error codes, fixture identities, event payloads and replay behavior. Nandha records the reviewed contract revision. Publish mock handlers and a signed test-token fixture so each owner can start feature work that day.

## 2. Sprint 1 backlog · foundation and first integration

**Nandha · CI-01 and ID-01/02.** Start a pnpm workspace with strict TypeScript, a Fastify service template, service Dockerfile, probes and an example migration. Open the repository ruleset/CI PR first. Implement email OTP request and verification with a fake clock and email adapter, then registration age checking, token rotation and logout. Test expired codes, reuse and uniform request responses. On day 10, one real identity token must authorize a Groups request through APISIX.

**Pavi · GRP-01 and GRP-02a.** Implement create/list/get group, member list and invite creation. Persist the owner, scope, invite binding and outbox. Use fake identity and policy responses. Build web/mobile create and invite screens. Implement accept and decline with replay-safe membership insertion. Demonstrate two accounts joining through a link, plus expired and wrong-recipient cases.

**Mohan · EXP-01, MOB-01 and MED-01a.** Build the pure minor-unit split engine with deterministic remainder allocation. For INR 10.00 divided three ways, assert 334/333/333 paise in the documented tie-break order. Cover fixed and basis-point inputs. Supply the Android navigation shell and auth screen, then prototype gateway-mediated upload against a private storage adapter. Keep the engine inside the Expenses workspace until Stage B.

**Niviya · RUL-01 and WEB-01.** Define the versioned policy catalog and seed all seven rule families, including future call limits. Build GetEffectivePolicy, global policy reads/writes and the web and admin shells. Integrate web login into the shell. Use mock admin claims locally. A stale expectedVersion must fail, an ordinary member must be refused, and a valid update must record the actor and reason.

**Day 5 checkpoint.** Each owner opens one independently runnable PR with fixture data. Swap one request/response pair with a consumer and show the UI consuming the contract. Each owner reports one acceptance result and one open dependency at the review.

**Day 10 checkpoint.** Integrate real Identity, Groups and Rules with TLS, a real database and APISIX. Show an age-denied registration, valid signup, group creation and invite acceptance. Record image digests, contract revision and observed results. Reopen the owning issue for any failed check.

## 3. Sprint 2 backlog · complete the MVP

**Nandha · ID-02b and NOT-01.** Finish admin MFA, revocation checks, verified-phone challenge and email delivery. Consume OTP/invitation jobs with recipient-scoped deduplication and bounded retries. Implement a test mailbox path for CI. Demonstrate a real delivery on staging when credentials are available. A pending SMS provider gets an explicit gap and owner in the demo report.

**Pavi · GRP-02b, RT-01 and LOC-01.** Finish transfer, remove and leave, plus concurrent capacity checks. Issue one-use WSS tickets, authorize subscriptions and support snapshot recovery after a stale cursor. Implement timed shares, point sequence checks, stop and pins. Deliver map and stop controls on web/mobile. Verify revoked membership blocks reads, writes and fan-out. Niviya can take map presentation work behind the snapshot fixture if Pavi's queue exceeds capacity.

**Mohan · MED-01b and MOB-02.** Build reserve/upload/complete, private storage, worker validation, EXIF removal, thumbnails and authorized downloads. Wire album screens on web/mobile. Demonstrate quota reservation under simultaneous uploads, release after rejection and denial after group removal. Integrate Android background location permission and foreground/background transitions with Pavi's share contract.

**Niviya · RUL-02 and UAT-01.** Integrate admin MFA, policy edit/history evidence and the feature-switch UI. A committed policy change publishes through the outbox. Coordinate real consumers with Pavi and Mohan. Lead cross-device acceptance, including loading, empty, denied and offline states. Record where an active screen needs to recover on reconnect.

**Day 15 checkpoint.** Replace membership, policy, event and storage doubles with real services for the integrated route. Run the happy path with a web owner and Android member. Turn location off, remove the member, and attempt photo access. Save actual timings and failing issue IDs.

**Days 16–20.** Day 16 exercises concurrency and replay. Day 17 captures performance and device evidence. Day 18 fixes and retests defects. Day 19 rehearses from fresh seed data on the candidate digest. Day 20 demonstrates that digest, records gaps and holds the retrospective.

## 4. Interfaces that let the team work in parallel

**Repository layout.** Proposed directories are services/{identity,groups,rules,realtime,location,media,notifications}, apps/{web,mobile,admin}, contracts/{http,grpc,events} and packages/test-fixtures. Keep the Media worker in Media's workspace. Share transport helpers and generated types. Each service owns its SQL migrations, persistence models and Docker image.

**Fixtures.** Seed owner Ana, member Ravi, an outsider and a scoped admin with synthetic data and stable IDs. Seed forming, full and active groups plus a revoked session. Fixtures include expiry, stale policy, forbidden role and dependency timeout cases. Sign tokens with a test-only key and configure the integration environment to trust its own issuer.

**Groups consumes Identity and Rules.** Day 2 fixes the age eligibility shape and the verified-recipient check. For contact-bound invites, Identity supplies a server-issued verified-contact claim or an authenticated lookup. Choose and test one at contract review. Groups checks that binding, policy and capacity before accepting. Use an atomic final-seat test. Raw DOB stays with Identity.

**Location and Media consume Groups and Rules.** Use CheckMembership and GetEffectivePolicy. Fail closed on authorization timeout. Start with positive, forming, removed and disabled fixtures. On day 15 run the same consumer tests against actual providers. A single service returning stale authorization fails its integration issue.

**Realtime and Notifications consume events.** Freeze membership.changed, policy.changed, invite.created, photo.submitted and photo.ready payloads with sample envelopes. A provider commits domain changes with its outbox. Consumers persist deduplication before ACK. Exercise duplicate delivery and a worker restart. Live points have an expiry and never enter durable event history.

**Service connections.** Client traffic uses APISIX on 443. HTTPS/mTLS listeners are Identity 8101, Groups 8102, Rules 8103, Realtime 8104, Location 8105, Media 8106 and Notifications 8107. Private gRPC listeners are 9101–9103 respectively for Identity, Groups and Rules. Stores use scoped credentials. DevOps receives the private port and certificate matrix on day 2.

## 5. Pull requests, CI and handoffs

**One issue to one merge.** Put the story ID, requirement, owner, acceptance example, dependency fixture and integration date on the issue. Branch from main, for example feat/grp-02-accept-invite. Open a draft PR and link the issue. Include the contract diff, migration/retry behavior, test output and screenshots where applicable. Squash merge after review and the required CI gate.

**Peer review.** Pavi reviews Nandha, Mohan reviews Pavi, Niviya reviews Mohan and Nandha reviews Niviya. Have an affected consumer review contract changes. Review within one working day. If the assigned reviewer is unavailable, another non-author reviews and records any consumer sign-off still needed.

**GitHub Actions belongs to the four students.** Every PR starts CI. Install from the lockfile, type-check, lint, run unit tests and validate OpenAPI and protobuf. Run provider/consumer tests, migrations against clean and seeded databases, and integration tests against PostgreSQL and Valkey for affected features. Build and scan affected images. A stable final gate reports required failures and cancellations. Merge builds publish digests and smoke-test evidence.

**Application handoff.** Each feature PR supplies the image build, configuration names, migration command, readiness dependencies, metrics and one smoke test. Nandha compiles the digest manifest. DevOps supplies staging, DNS, APISIX route configuration, network policy, trust roots, provider secrets and storage. The students verify application behavior through the supplied gateway.

**Blocked work.** If staging is late, run the service and contract suites locally and keep the staging gate open. If SMS or email is delayed, demonstrate the adapter contract locally, identify the provider owner and record outstanding real delivery. If authorization or media validation fails, hold the affected feature and retest it before accepting the milestone.

## 6. Day-20 acceptance and decision

**1 · Identity and membership.** Nandha signs in on web, Mohan on Android. Pavi creates the group and issues link, email and phone invitations against their configured transports. Show accept, decline, maximum capacity, transfer, leave and removal. Test the registration/join age boundaries separately. Attach negative-test results and a timestamped invite-to-peer measurement for the under-2-second target.

**2 · Location.** With an active membership, share for a time limit, background the Android app, place a pin and observe the web map. Stop the share and try a late point. Repeat with permission denied, expired share, reconnect and removal. Report sample count, network/device profile and p95 sender-to-viewer latency against 3 seconds.

**3 · Photos.** Upload a 10 MB image under the agreed 4G profile. Show quota reservation, processing, thumbnail and authenticated download. Record preview-visible and full-file-ready times against the under-5-second requirement and state the agreed acceptance endpoint. Check unauthorized access after removal, malformed input and quota exhaustion.

**4 · Rules.** Niviya changes the global location switch while both clients are online. Observe the old share disappear, and submit a new update from the still-open client. Attach the rejection, propagation time against the proposed 5-second target and rule version. Test role denial, stale edits and audit evidence. Region/organization end-to-end administration follows in Stage B.

**5 · Release record.** Link the contract revision, candidate commit, image digests, PR approvals, CI run, staging environment, demo recording and test results. Give each criterion a Pass, Fail or Pending with owner and date. The four feature owners review evidence and Niviya records the milestone decision. Carry open items forward explicitly. A mock-only or unmeasured result stays Pending for its real-environment criterion.

**Stage B entry.** Proceed with the integrated journeys once the Stage A demo and its required gates pass. If the team chooses a partial milestone, record the exact exception and retest date. Full call capacity, 5,000-user/500-call load, security report and restore drill remain Stage C release gates. Prototype expense tests from Sprint 1 contribute to the later ledger evidence.
