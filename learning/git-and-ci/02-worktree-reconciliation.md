# 02 · Worktree reconciliation and a safe release checkout

[CI index](README.md) | [Previous · Browser runner](01-browser-runner.md) | Next: none.

## Why the main folder stayed dirty

A Git worktree is another checkout of the same repository. It shares commit history and branches, but has its own working files and index. The index is the staging area for the next commit. Committing in `.tmp/identity-release-gaps` did not commit files in `D:\fullstack-project`; merging its PR remotely did not switch or update the main folder either.

| Before | Reconciliation approach |
| --- | --- |
| Main folder remained on the old replay-client branch with uncommitted A06 changes | Preserve its exact state, then use release as the primary checkout |
| Some code was already merged, while its older local copy was still modified | Compare against release/current integration instead of overwriting newer code |
| Detailed service lessons were ignored and absent from release | Recover the missing lessons and connect existing indexes |
| Local authoring outputs contained generated files and scratch scripts | Preserve source snapshots on a safety branch; retain artifacts locally under ignored outputs |
| PR #38 and its newer task notes lived in another worktree | Include the reviewed implementation and outstanding notes in the reconciliation candidate |

## Preserve first

The verified backup is `.tmp/reconcile-backup-20261222-213634`. Its manifest records source paths, copied paths and SHA-256 digests for 174 files. A digest is a compact fingerprint used here to check that copied bytes match. The backup also retains original Git diffs, staged changes, refs and worktree heads. Private `.env` files were copied into the ignored local backup, never staged or published. Dependency stores were left in place.

The local `fix/preserve-workspace-20261222` branch records original source/learning/configuration changes in `1127b25` and local tracker authoring sources/audit in `e5bee28`. It intentionally represents the old workspace, including superseded code. Do not merge it wholesale into release: doing so would reintroduce old implementations. It is a recovery reference, not the tested product candidate. Generated images, logs, databases, secrets and runtime keys stay local.

Inspect without replacing current files:

```sh
git worktree list
git status --short
git branch --show-current
git show fix/preserve-workspace-20261222:services/identity/src/routes.ts
```

`git show branch:path` reads a committed file from that branch without checking it out. A preservation branch can contain older code; compare its differences before restoring any part. Avoid blanket reset/clean operations when recovering work.

## What is carried forward

Previously merged A06 authorization/session/TLS changes remain the newer release versions. Missing code improvements are integrated into their current owners rather than restoring the old full test helper. `tests/helpers/a05-complete.ts` now delegates to `scripts/local/providers.ts`, so fixture changes belong in that shared provider module.

The recovered test changes include bounded outbox retry in the presence of unrelated pending events, skipping malformed retained poison records when counting one event, a documented Windows cold-load allowance, an explicit browser-channel override and invitation masking in screenshots. The event assertion still requires the expected number of copies of the exact event; ignoring non-JSON history does not suppress a failure for the event being tested.

The GroupFeed dependency is narrowed to the method it uses:

```ts
private readonly replay: Pick<ValkeyReplay, 'append'>,
```

`private readonly` creates a property only class methods may access and cannot replace. `Pick<Type, 'name'>` is a TypeScript utility that selects one property from another type. Here it requires an `append` method with ValkeyReplay's actual signature. The outage test can supply a wrapper that fails only this consumer without spying on the real shared cache used by the background producer. This changes the declared dependency, not production replay behavior.

Cleanup attempts resources in order and collects failures instead of abandoning all later cleanup at the first rejection. Browser shutdown precedes Vite and provider shutdown. Provider shutdown stops the worker loop, closes service listeners/transports and pools, and restores saved environment variables even if a close operation fails. `AggregateError` reports collected failures after cleanup. `A05_DEBUG_CLOSE=1` prints resource names only; it never prints credentials or message contents. A rejected close is recoverable for later cleanup; an operation that never settles can still hit the test hook timeout.

From [the A05 suite](../../tests/a05-complete.test.ts):

```ts
const failures: unknown[] = [];
for (const close of [() => browser?.close(), () => vite?.close(), () => env?.close()]) {
  try { await close(); } catch (error) { failures.push(error); }
}
vi.unstubAllGlobals();
vi.unstubAllEnvs();
if (failures.length) throw new AggregateError(failures, 'A05 cleanup failed');
```

`unknown[]` is an array whose values must be checked before using them as a particular type. Each `() => ...` is a function called later; `?.` skips a close when setup never created that resource. The loop awaits each close in order. Catching a rejection records it so the next resource still gets a close attempt. Global/environment test replacements are removed before reporting failures. This differs from returning immediately on the first exception, which could leave listeners or credentials configured for later tests.

The local HTTPS adapter uses `agent: false` to avoid retaining a pooled keep-alive connection past fixture shutdown; it still supplies the disposable CA and optional mTLS credentials. TLS verification remains enabled. Test browser defaults remain system Chrome on Windows and Playwright Chromium elsewhere; `A05_BROWSER_CHANNEL` explicitly overrides that choice for the A05 test.

## Source, generated files and indexes

The recovered 43 missing learning files remain under their existing service/tool areas. Existing newer lessons are not replaced with older snapshots; the preservation branch retains those original bytes. Safe project Codex/Postman configuration and the supplied planning workbooks are versioned. The public sheet is still the status authority; recovering XLSX files does not edit it.

`outputs/` and `.pnpm-store/` are ignored generated/local directories. ESLint ignores these same areas, so local authoring artifacts cannot break application lint. This does not ignore `learning/`, services or maintained tests. The original tracker authoring scripts and input JSON are additionally committed on the local preservation branch and retained physically in outputs after the release switch.

## Verify the primary checkout

After the candidate's tests and CI pass and it is merged, fast-forward the main checkout to release. Check:

```sh
git branch --show-current
git status --short
git rev-parse HEAD
git rev-parse origin/release
git worktree list
```

Expected: branch is `release`, short status is empty, and both commit IDs match. Install the release lockfile's workspace dependencies before running its commands; dependencies from an older branch are not proof the new checkout is runnable. Keep local env/artifacts and other worktrees until their preservation is verified. No worktree removal or cache/database deletion is required to make the primary checkout current.

Exercise: explain why a clean PR worktree and a dirty main folder can coexist. Interview question: why is copying an entire older helper over a newer shared provider architecture unsafe even when the older file contains useful fixes?

## Executed candidate verification

The reconciled candidate passed Node 24 lint, root/mobile types, contract validation, server/web/admin builds and **309 ordinary tests** (110 opt-in skips). A dedicated run enabled both browser journeys and passed **13 integration tests with no skips**, including signup, actual event/replay delivery, gateway/profile/Media/Inbox and logout denial. The changed process-recovery/outbox suite passed **9 actual PostgreSQL/Valkey tests**. Two recovered TOML files parsed and five XLSX archives passed ZIP integrity checks; the workbooks were preserved byte-for-byte rather than edited.

All 18 non-preservation worktree heads are already ancestors of the integration branch. Only the two intentional old-workspace preservation commits remain outside it; their meaningful current changes were reconciled selectively. No worktree was deleted. Hosted checks and the final main-checkout HEAD/status are verified during delivery; the backup and preservation branch remain available afterward.
