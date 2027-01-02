# CircleUp redesign: how to unblock the remaining work

This is a backend/content/testing handoff, not a claim that the proposed contracts exist. UI work stays on `feat/full-ui-redesign`. No PR may be opened without the user's permission. See [screen status](REDESIGN_STATUS.md) and [implementation plan](REDESIGN_IMPLEMENTATION_PLAN.md).

## What you need to do next

1. Assign an Identity/backend owner to the three completely blocked member screens below. Confirm the product decisions in the third column before implementing them.
2. Have each service owner agree the missing response fields and authorization with the UI owner, update [OpenAPI](docs%20v2/openapi.json), and implement the contracts with tests. Update [events](docs%20v2/valkey-events.schema.json) or [internal RPC](docs%20v2/internal.proto) only where that feature needs them. Do not send mock values as production data.
3. Provide a running test/staging environment and approved disposable member, parent, teacher and admin accounts. The UI can then integrate the agreed contracts and verify success, refusals, expiry and retries against actual services.
4. Provide an Android device/emulator and a Mac/iOS test environment for the remaining native acceptance, with the test API gateway/TLS configured. The ARM64 debug APK builds, but it needs Metro; building it does not establish device behavior.

You do not need to resolve every optional metadata widget before reviewing the supported UI. A documented decision to omit a field is also a valid scope decision. It must be distinguished from implementing it.

## Priority 1: three entirely blocked screens

| PDF screen | Backend owner and work needed | Product decision needed from you | Acceptance before UI completion |
| --- | --- | --- | --- |
| **1.6 Verify phone** | **Identity + SMS delivery:** request/resend/verify operations for the PDF's six-digit SMS code, verification state, normalized phone ownership, expiry and retry/refusal results. No such member contract currently exists. | Is phone verification required or optional? At which account stage? Supported countries, SMS provider, change-number and recovery behavior. | Real test-provider flow verifies a number; wrong/expired/reused codes and resend limits behave correctly; unverified accounts follow the agreed access rules. |
| **8.9 Account suspended** | **Identity + moderation owner:** member-safe suspension reason and end date, plus restricted access to the member's own data download and sign-out. Existing admin suspension alone does not expose this member-screen contract. | Supply approved reason templates/support destination and define temporary versus permanent suspension. The PDF already requires hiding reporter identity, refusing post/call/join and retaining data download; these are not new open questions. | A suspended test account reaches the real reason/date screen; post/call/join remain refused; authorized self-export/sign-out still work; reinstatement and absent expiry behave correctly. |
| **8.10 Warning** | **Moderation/Admin + member delivery owner:** an authorized warning read/feed contract, member-safe content and persistence for the PDF's acknowledgement action. | Define which moderation action issues a warning, acknowledgement/reappearance across devices and warning expiry/escalation policy. Supply the support destination. The PDF already keeps normal features enabled and hides reporter identity. | Only the intended member sees/acknowledges the warning; retry and cross-session persistence follow the agreed rules; the warning itself does not disable normal features; own data download remains available. |

Start contract review from [Identity routes](services/identity/src/routes.ts), [admin moderation/catalog routes](services/admin/src/routes.ts) and the relevant OpenAPI schemas. The operations above are requirements, not invented endpoint names.

## Priority 2: partially represented design details

| Area / screens | Missing contract or content | Who should act / decision |
| --- | --- | --- |
| Registration / **1.3** | A public/member-safe selectable region catalog. Existing admin catalogs require admin grants. | Identity/Admin owners agree a read contract and which geographic regions are selectable. Keep current valid region entry until available. |
| Code errors / **1.7** | Remaining attempts and an exact server lockout deadline. | Identity owner decides whether to expose these values or approve the existing generic error/cooldown presentation. The UI must not infer server counters. |
| Circles / **2.1–2.5, 2.7** | Cross-circle upcoming-event summaries; invitation inviter/roster/date; joined dates; owner-only expense setting. | Groups/Events owners define authorized summaries. Confirm whether the owner-only setting is required; if so, Groups/Expenses must enforce it on the server, not just hide a button. |
| Chat/polls / **4.1–4.9** | Online presence, pinned plans and per-option voter identities. | Groups/Realtime/Events owners agree visibility, lifetime and identity disclosure before adding fields. Existing count-based results remain functional. |
| Photos / **5.1–5.5** | Storage usage/quota, folder counts, uploader display names and photo timestamps. | Media owner supplies authorized metadata and counting/pagination rules. Keep absence distinct from zero usage or an empty folder. |
| Payments / **6.4–6.5** | The PDF's UPI/Cash/Bank method field and payment dates. Settlement input accepts only recipient and amount; its response omits creation/confirmation dates even though the database stores timestamps. | Expenses owner agrees optional/required method values and backward compatibility, adds method persistence and date/response fields, and validates idempotent retries. This records how payment happened; it does not initiate a bank/UPI transfer. Keep unsupported selectors/dates absent until the contract exists. |
| Calls / **7.4–7.5** | Call duration, participant-summary metrics and absent participant images. | Calls owner defines which live/end-of-call fields and authorized images are available. Initials remain the fallback. |
| Blocked people / **8.8** | Names and blocked dates; current Groups list returns IDs. | Groups/Identity owners agree permitted display metadata, including deleted or inaccessible accounts. See [current block list](services/groups/src/blocks.ts). |
| Classes / **9.4–9.7** | Teacher-authorized school selection, per-student reminder/settings operations and reliable invitation delivery status. | Groups/Identity/Admin/Notifications owners agree teacher-to-school authority and reminder limits. Define queued/sent/failed states; do not promise delivered email from a saved request alone. |
| Admin / **10.2, 10.6–10.10, 10.13–10.17** | Dashboard call time series; user circles/report metadata; group storage; teacher school/class metadata; place type; organisation member counts. | Owning services supply scoped fields with pagination/count definitions. Preserve existing admin scopes and small-count suppression. Product must define place categories before the catalog accepts them. |
| Legal documents / **8.13** | Complete approved Terms and Privacy documents are absent from the PDF. | Product/content owner supplies approved documents, version and destinations. The approved PDF summary is already shown. |

The admin place **map preview is now implemented from existing latitude/longitude**; it does not require a new backend map field. Place **type** remains a separate contract gap.

## Existing decisions that need no further backend work for this redesign

- Admin login stays email → email code → authenticator. Regions are geographic; schools remain under Organisations. Region name and service-owned rules save separately.
- Places **Shown to** stays omitted. Reintroduce it only after a later product decision and server contract.
- Data export stays a direct download. Parent requests use the existing no-invitation-email flow and accurate copy.
- Sharing keeps existing durations/lifecycle rules; arrival alerts go to eligible unmuted members. Calls use the existing combined audio/video rule.
- Offline retains drafts with manual Send; no automatic queue/delivery is promised.
- Money records payments; the redesign does not require a money-transfer provider.
- Native admin layouts are not in the supplied design. Admin remains web unless the product scope and design change.

## Testing/environment actions

| Limit | What you can provide or arrange | What it enables |
| --- | --- | --- |
| No attached Android device or configured emulator | An ARM64 Android test device, or a configured emulator with a matching build, a reachable configured test gateway/TLS, and Metro for the debug APK. | Actual maps/tiles/GPS, hide/background sharing, permission denial/retry, photo picker/upload, microphone/camera, calls, offline/airplane-mode/resume, keyboard/layout and accessibility checks. |
| No Mac/iOS runtime | A compatible Mac/iOS build and simulator/device environment. | iOS native compilation and the same platform-specific acceptance flows. |
| External delivery/storage/calls not verified | Configure the existing staging email/push, private object storage and LiveKit integrations, with test recipients and disposable media. | Actual delivery, processing, download, call recovery and notification acceptance. Local mailbox/storage fixtures do not prove these providers. |
| Some backend/browser acceptance remains gated | Keep Docker/test infrastructure available; provide staging for checks that depend on real providers or role provisioning. | Additional connected browser acceptance against actual services. Synthetic browser responses and Node native mocks remain explicitly identified. |

After each owner delivers a contract, connect only that affected UI, verify its state matrix, and update the implementation plan/status. Publishing, pushing and raising the single PR to `release` remain subject to the user's explicit instructions.
