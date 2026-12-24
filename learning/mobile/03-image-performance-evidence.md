# 03 - Image performance evidence (MO-A07)

[Previous: Android location sharing](02-android-location-sharing.md) | [Next: Android host and Back navigation](04-android-host-navigation.md) | [Learning index](README.md)

## Scope and current status

The sponsor has not confirmed the 4G profile or whether under five seconds means preview or full-file readiness. Record both; N-06 acceptance remains **Pending**. Android device testing and deployed-provider acceptance are deferred. Desktop fixtures cannot establish either pass.

| Before | After | Files |
| --- | --- | --- |
| Upload progress and processing state only | Optional elapsed-time evidence from Upload to separate milestones | `packages/media-client/timing.ts`, `index.ts` |
| Thumbnail response bytes only | Image load callback marks the preview; opt-in report export | Web `features/Album.tsx`, mobile `features/photos/AlbumScreen.tsx` |
| No exact-size reproducible input | Decodable synthetic JPEG and local browser runner | `scripts/media-performance-fixture.ts`, `media-performance-browser.mts` |

## One upload through the code

`PhotoTimings` is a class: each instance holds its own samples and monotonic clock. A monotonic clock measures durations without wall-clock adjustments. The normal singleton is disabled. Development flags explicitly enable it. No automatic download probe runs in ordinary mode.

```ts
timings.begin(attempt, blob.size, signal);
```

This runs inside `upload`, before reservation, authentication and network work. `attempt` is the existing retry object. A `WeakMap<object, Sample>` associates that object with its first start time. Retrying the same object does not start a faster new trial. Selecting another input or editing its caption creates another attempt through the existing hook. Invalid selections are rejected before recording.

After reservation, `bind` associates the photo with the sample internally. Neither that ID nor its group, captions, image bytes, filenames or credentials is exported. `Partial<Record<TimingPhase, number>>` means a dictionary whose permitted milestone keys are optional. A missing milestone stays missing, rather than becoming a misleading zero.

```ts
if (sample.phases[phase] !== undefined) return;
const elapsed = this.clock() - sample.start;
```

`undefined` means not measured; `0` is a valid duration. Each milestone keeps its first observation. The recorder stores PUT acceptance, completion acceptance, first observed ready status, thumbnail-body receipt, rendered image load and full approved-body receipt. All durations use the same starting point, in milliseconds.

```tsx
onLoad={()=>photoTimings.mark(photo.id,'previewVisible')}
```

React calls the arrow function after the thumbnail loads. This records image loading rather than incorrectly calling an HTTP response a rendered preview. Web lazy loading means an offscreen thumbnail may wait for scrolling. This is an uploader observation, not a recipient delivery measurement or a guarantee of human visual perception.

```ts
if (timings.claimProbe(item.id))
  void api.content(group,item.id,'download',timings.signal(item.id))
    .catch(()=>timings.fail(item.id,'download-failed'));
```

`claimProbe` returns true once, only for a tracked upload. `void` starts the promise without delaying the album response; `.catch` records failure. This diagnostic request reuses authenticated content handling and the upload's cancellation signal. Navigation, background suspension and logout abort that lifetime. It adds concurrent traffic alongside the thumbnail, so record that workload when interpreting results. The ordinary user Download button is unchanged.

The existing five-second processing poll remains unchanged. `processedReady` includes its observation delay. A result above five seconds must stay in the evidence; it must not be discarded or corrected by subtracting the polling delay.

## Reports and limitations

Reports contain each sample, its original byte count, environment snapshot, separate preview/full durations, failure codes, incomplete counts and nearest-rank p50/p95/max. A retry keeps its failure flag even if it later succeeds. Repeated identical failure codes are deduplicated; this is not a count of individual HTTP retries. Summary distributions use available milestone observations; always inspect failed and incomplete counts alongside them.

Retention stops at 30 samples per application process. Export before reaching the limit, then reload/restart for another batch. Reload loses unsaved measurements. Environment defaults are unrecorded, including unknown speeds/RTT/loss as `null`. Zero is reserved for a measured zero. Never rename an unshaped desktop run to 4G.

Before a measured batch, configure `photoTimings.enable({...})` in the development setup with platform, non-personal device model, OS, build, camera/synthetic source kind and network kind. Its `network` object records upload/download Mbps, RTT milliseconds and loss percent. Read the exact interface in `timing.ts`; populate measurements only when known. Configuration is snapshotted at `begin`, so changing it later cannot relabel older trials. Labels are limited to 80 characters; include no personal information. Approval is always Pending in this implementation.

The web export downloads JSON through a temporary object URL, then revokes it. Native export writes a temporary cache file, opens the existing share sheet and deletes the owned file afterward or on unmount. Export uses existing sharing modules, with no new dependencies. Native behavior still needs the deferred device check.

## Local verification commands

Use the repository's Node 24 and locked pnpm dependencies. Generate a fresh filename: the generator refuses to overwrite an existing file.

```powershell
node --import tsx scripts/media-performance-fixture.ts .tmp/a07-input.jpg
pnpm media:album:demo
```

In another terminal:

```powershell
$env:VITE_MEDIA_TIMING='1'
pnpm exec vite apps/web --mode album --port 5173 --strictPort
```

In a third terminal with Chrome installed:

```powershell
node --import tsx scripts/media-performance-browser.mts .tmp/a07-input.jpg .tmp/a07-local-timings.json
```

The runner uses an isolated headless Chrome session and synthetic demo email login. It sends three 10,000,000-byte inputs through the local PostgreSQL/media worker/private-storage flow and exports the report. Identity and Groups are fixtures. Failed harness runs also export observations; preserve them separately before rerunning. The generated JPEG contains random pixels and explicit comment padding, verified by decoding. It is a transport fixture, not a representative camera image. Record the printed padding count with results.

For the eventual Android build, set `EXPO_PUBLIC_MEDIA_TIMING=1` in development and restart Metro. Both flags are gated by development mode. Use a real 10 MB camera input and verified provider handoff when authorized to resume device testing. Record device/OS/build, source properties, measured or shaped uplink/downlink/RTT/loss, test count, failures and both endpoints. Ask the sponsor to approve the profile, endpoint and sampling rule before declaring acceptance. The under-five-second criterion is not automatically evaluated here.

## Recorded local results - 21 December 2026

[Raw final batch](../../docs%20v2/evidence/mo-a07-local-timings.json): three completed trials, zero upload failures, preview median 5254.8 ms / maximum 5329.1 ms; full-file median 5249.1 ms / maximum 5325.0 ms. These exceed five seconds even on unshaped localhost. The five-second status poll contributes to the observation; it has not been removed from reported durations. The JPEG contains 103451 comment/padding bytes of its 10,000,000 bytes.

The first harness attempt timed out between uploads before report preservation was added. Its timing snapshot is unavailable; do not count it as a successful trial. A subsequent [incomplete three-sample run](../../docs%20v2/evidence/mo-a07-incomplete-harness.json) retained two complete observations and one incomplete observation. A [duplicate-caption harness failure](../../docs%20v2/evidence/mo-a07-duplicate-caption-harness.json) retained its incomplete upload. The runner now uses unique synthetic captions, waits for upload-idle and explicitly polls both milestones. The final three-sample batch verifies the corrected harness. Earlier partial runs remain separate; none is removed to improve percentiles. An unrelated missing favicon returned HTTP 404; no page JavaScript errors occurred in the final batch.

## Verification and next extension

Recorder/client tests cover opt-in behavior, bounds, retry timing, cancellation, first milestone preservation, zero durations, privacy of exports and one authenticated probe. Final `pnpm check` passed: lint, web/native TypeScript, 60 API paths and 22 event examples, 276 tests and production web/admin builds. Another 101 integration tests stayed gated/skipped; they are not passes. The local browser run verifies the actual image load callback and JSON download. Android permission, native rendering/share cleanup and real-network behavior remain pending.

Once the sponsor confirms the profile and endpoint and device work resumes, attach all raw trials and failed results, then update this guide and the tracker with the accepted N-06 outcome. Replace the permanently Pending assessment only when that evidence exists.

Exercise: explain why `previewVisible === undefined` is safer than `!previewVisible` for a zero-millisecond test. Why must a retry reuse its original start time? Why does a fast localhost result say nothing about the sponsor's 4G acceptance?
