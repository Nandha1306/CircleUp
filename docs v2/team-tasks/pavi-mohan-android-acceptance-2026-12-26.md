# Android acceptance handoff — Pavi and Mohan

Prepared 26 December 2026 against release
`7bac1bcf3f4bd63a0868e0c893dbf076081c17d9`.
**Checklist prepared; physical acceptance NOT TESTED.** No Android compilation,
export, installation, device connection or production delivery was attempted.
Browser/fake-media passes and the [Arrival Alerts readiness PR #113](https://github.com/Nandha1306/CircleUp/pull/113)
are supporting evidence, not Android acceptance.

## Coordination and prerequisites

Mohan owns the Android artifact, device setup and native issues. Pavi owns the
Groups/Location journey and backend privacy observations. Calls defects go to
Nandha; Notifications integration defects go to Niviya. Niviya records shared
end-to-end acceptance. These are handoff responsibilities, not newly approved
feature scope.

Mohan: please confirm the following in the GitHub handoff thread before a session:

- An **existing** installable APK/development build, its exact source commit,
  application ID/version and approved artifact location. A Hermes export is not
  an APK. Compilation remains Mohan's responsibility; this task does not retry it.
- Two available physical Android phones, their models/OS versions, and a testing
  window. Record each phone independently; an emulator does not satisfy this gate.
- An already approved, device-reachable gateway with valid trusted TLS, backend
  release and configured `/v1` base URL. Desktop `localhost` is not a phone's
  localhost. Do not expose, restart or reconfigure the preserved acceptance runtime
  or disable certificate validation to make this checklist pass.
- A synthetic-only account/OTP source and an approved way to supply synthetic
  coordinates on the phones. If that provider is unavailable, mark movement
  checks BLOCKED. Do not collect personal movement or install unapproved tooling.
- Whether the supplied artifact includes the reviewed Location/logout fixes.
  Pending PRs #109–#112 and #113 must not be described as merged into release.

No artifact/device/gateway availability or session time has been confirmed by
Mohan in this record. Coordination is a request, not evidence of his acceptance.

Use the existing [mobile setup](../../apps/mobile/README.md),
[Android sharing lesson](../../learning/mobile/02-android-location-sharing.md),
[host/navigation lesson](../../learning/mobile/04-android-host-navigation.md), and
[Location lifecycle lesson](../../learning/mobile/06-location-lifecycle.md).
Keep `EXPO_PUBLIC_API_MODE=gateway` and the approved HTTPS `/v1` base URL in
Mohan's provided artifact. Public bundle settings must contain no secrets.

## Execution matrix

Use separate synthetic accounts on phones A and B; a third synthetic account
can remain in a separate browser context for member removal/unauthorized access.
Only an isolated synthetic circle and synthetic images, expenses and events may
be created. Device permission/media checks can use real hardware; movement uses
synthetic coordinates and does not certify GPS accuracy.

| ID / scenario | Steps and expected result | Owner | Current result |
|---|---|---|---|
| AND-01 Artifact and connectivity | Record app/backend commits; launch the existing artifact on each phone. Trusted gateway and real services work; mock/local-demo screens are not mistaken for gateway mode | Mohan | NOT TESTED; prerequisites unconfirmed |
| AND-02 OTP and account isolation | Sign in A/B with different synthetic accounts using the approved local OTP source. Each sees only its own session; wrong/expired OTP is rejected. Never include codes or tokens in evidence | Mohan / Pavi | NOT TESTED |
| AND-03 Android Back | Idle OTP returns to email; busy OTP cannot submit stale work. Map/Photos return to overview then circles; root retains Android's normal behavior | Mohan | NOT TESTED |
| GRP-01 Demo and fresh circle | Verify three named demo members. Create a new synthetic circle, invite B, accept, and decline a separate invitation. Names and membership refresh on both phones | Pavi | NOT TESTED |
| GRP-02 Removal, leave and access denial | Owner removes B or B leaves a disposable circle; former member cannot read its location or perform group actions. No existing circle/data is deleted | Pavi | NOT TESTED |
| LOC-01 Default off and denial | Deny consent and separately deny foreground OS permission. Neither action creates a share or starts updates; map attribution remains visible | Pavi / Mohan | NOT TESTED |
| LOC-02 Explicit foreground sharing | Confirm the named group and bounded duration. Sharing starts only after admission and permission; peer receives synthetic movement and stationary refresh through the gateway | Pavi / Mohan | NOT TESTED |
| LOC-03 Cancel stale confirmation | Open confirmation then navigate away/background before accepting. Returning cannot start an obsolete share | Mohan / Pavi | NOT TESTED |
| LOC-04 Foreground lifecycle | During foreground-only sharing, hide/lock/leave the screen. The configured lifecycle stops collection and peers lose active access; resuming requires fresh consent | Mohan / Pavi | NOT TESTED |
| LOC-05 Optional background path | Only if supported in the supplied artifact: request separate explicit background consent, OS permission and Android 13+ notification permission. Verify persistent indicator and bounded expiry. Denial/revocation stops subsequent emissions; do not silently enable background collection | Mohan | NOT TESTED; conditional |
| LOC-06 Stop, expiry and logout | Stop or let the selected bounded share expire; peer snapshot no longer exposes it. Log out during sharing: share cleanup precedes session revocation, then old credentials cannot update location. Record network statuses without credentials | Pavi / Mohan | NOT TESTED; exact artifact fix inclusion required |
| LOC-07 Eligibility loss and outage | In isolated fixtures, remove the sharer/viewer; access ends. Approved transient network interruption clears stale access and recovers without automatic new consent. Never stop shared services to simulate failure | Pavi / Mohan | NOT TESTED |
| ARR-01 Local Arrival Alerts controls | If present in the artifact, use only synthetic pins/coordinates to verify optional consent and withdrawal. No production consumer, push/email or arrival inbox delivery is enabled or claimed | Pavi | NOT TESTED; delivery remains BLOCKED |
| SHARED-01 Photos | Use a synthetic image to check picker, upload/view/download/delete, folder and cover selection. Report media defects to its owner | Mohan | NOT TESTED |
| SHARED-02 Physical calls/media | Two real phones ring/join/decline/leave; native mic/camera controls and Android permissions behave correctly. Use test imagery and a neutral test phrase. Report Calls defects to Nandha | Mohan / Nandha | NOT TESTED |

Do not mark physical GPS accuracy, Android notifications, native picker, audio
hardware or camera hardware PASS from browser simulation. Repeat only failing
or changed scenarios after a fix, recording both artifact commits.

## Evidence and completion

For each row record date/time, phone A/B model and OS, exact app/backend commits,
synthetic account aliases, expected/actual result, PASS/FAIL/BLOCKED/NOT TESTED,
sanitized screenshot/log reference, defect owner and retest reference. Keep OTP,
MFA secrets, access/refresh tokens, certificate keys, personal coordinates and
other people's media out of evidence. Do not attach full network archives with
credentials.

Use this result template; do not prefill a pass:

```text
Scenario ID:
Device / app commit / backend commit:
Expected:
Actual:
Result: NOT TESTED
Sanitized evidence:
Defect owner / dependency / retest:
```

Android rows remain Partially implemented until real-device acceptance passes.
No physical result or approved testing window is asserted by this document.
Before implementation, Teacher Tracking separately requires the
[open governance and contract decisions](location-next-phase-proposals.md#teacher-tracking-decision-register--26-december).

## Remaining assigned work audit

| Pavi work | Independently actionable now? | Next dependency |
|---|---|---|
| CU-116/CU-134/CU-145 physical Groups/Location acceptance | Checklist and owner coordination prepared; physical execution remains unverified | Mohan confirms existing artifact, two phones, trusted gateway and synthetic provider |
| APP-US-024 Arrival Alerts integration | Eleven readiness tests and evidence published in draft PR #113; existing successful tests need no repetition | Nandha's account-status RPC, Niviya's consumer/adapters and approved workload provisioning |
| APP-US-023 Teacher Tracking | Governance/contract register consolidated only | Eight explicit decision approvals and versioned contracts; no implementation authorized |
| Pending local fixes/acceptance changes | PRs #109–#112 remain separate and await review; no duplicate implementation or merge | Reviewer approval; any confirmed Pavi-scope defect can be handled separately |

No further production task was identified as independently unblocked in the
inspected release/task documents. This is a repository handoff audit, not an
update to the master Tracker or a claim that another owner has accepted work.
