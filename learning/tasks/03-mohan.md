# Mohan: task A01 to A08

[Task index](README.md) | [Previous](02-pavi.md) | [Next](04-niviya.md)

Read these sections in numeric order. Source presence means implemented code exists; it does not by itself mean the task is signed off. Verification is recorded separately in [integration evidence](05-integration.md).

## MO-A01 · Mobile shell and login

**Task goal:** Wire email OTP signup/login, navigation slots and API configuration.

**Source:** [apps/mobile/features/auth/controller.ts](../../apps/mobile/features/auth/controller.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
export class LoginController {
  state = initial();
  private listeners = new Set<() => void>();
  private session?: Session;
  private expiresAt = 0;
  private profile?: Profile;
  private revision = 0;
  constructor(private api: MobileApi, private now = () => Date.now()) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.state;
  private patch(patch: Partial<LoginState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(listener => listener());
  }
  private save(session: Session) { this.session = session; this.expiresAt = this.now() + session.expiresIn * 1000; }
  private message(error: unknown) { return error instanceof ApiError ? error.message : 'Something went wrong. Please try again.'; }

  // A lost refresh response might already have consumed the rotating token.
```

**Language and syntax:** A class retains state across calls. Listener callbacks notify React after state changes. `private` properties protect internal bookkeeping. The screen subscribes to state and renders the current step rather than directly manipulating controls.

**Business logic and order:** The controller separates the mobile login state machine from visual components. Requesting a code, verifying it, loading groups and logging out are distinct transitions. Credentials stay in the owning auth flow; API failures must not silently switch a real session to demo accounts.

**Before → after:** this task adds mobile shell and login to its dependencies (Identity fixture). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Trace one valid email through requestCode(), verify(), and loadGroups().

**Acceptance target:** Valid sign-in opens group list. This is the target from planning, not a claim that every environment has passed.

## MO-A02 · Media schema and owned policy

**Task goal:** Implement albums, photos, quotas and media policy table with versioned edits.

**Source:** [services/media/src/policies.ts](../../services/media/src/policies.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
export class PolicyStore {
  constructor(readonly pool: Pool) {}

  // Call inside a transaction holding lockPolicies. Context comes from the
  // trusted Groups adapter, never from client-controlled region headers.
  async effective(client: PoolClient, context: Partial<PolicyContext>): Promise<MediaPolicy> {
    const result = await client.query(`SELECT enabled, image_max_bytes, group_storage_max_bytes
      FROM media.policies WHERE scope_type = 'global'
      OR (scope_type = 'region' AND scope_id = $1)
      OR (scope_type = 'organization' AND scope_id = $2)
      ORDER BY CASE scope_type WHEN 'global' THEN 0 WHEN 'region' THEN 1 ELSE 2 END`,
    [context.region ?? null, context.organizationId ?? null]);
    const values: Partial<MediaPolicy> = {};
    for (const row of result.rows) {
      if (row.enabled !== null) values.enabled = row.enabled;
      if (row.image_max_bytes !== null) values.imageMaxBytes = Number(row.image_max_bytes);
      if (row.group_storage_max_bytes !== null) values.groupStorageMaxBytes = Number(row.group_storage_max_bytes);
    }
```

**Language and syntax:** Constructor properties retain a database pool. Async methods return promises. Scope is a discriminated union: its type field determines whether an id is required. Version checking prevents one admin from overwriting another admin edit.

**Business logic and order:** Media owns upload limits, storage policy and its audit records. A missing regional or organization override inherits effective values. The initial global policy is disabled until an authorized operator confirms deployment limits; an integration test must activate it explicitly.

**Before → after:** this task adds media schema and owned policy to its dependencies (Object-store adapter). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Read the current global version, update with that version, then repeat with the stale version.

**Acceptance target:** Parallel reservations obey group cap. This is the target from planning, not a claim that every environment has passed.

## MO-A03 · Gateway upload and completion

**Task goal:** Implement bounded upload, complete, expiry cleanup and outbox.

**Source:** [services/media/src/uploads.ts](../../services/media/src/uploads.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
  async upload(user: string, group: string, photo: string, token: string, type: string, bytes: Buffer, context: PolicyContext) {
    await transaction(this.pool, async client => {
      const policy = await this.policy(client, context);
      const row = await this.photo(client, user, group, photo);
      if (row.upload_token !== token) throw new MediaError(403, 'INVALID_UPLOAD_TOKEN', 'Upload token is invalid');
      this.active(row);
      if (bytes.length > policy.imageMaxBytes) throw new MediaError(413, 'IMAGE_TOO_LARGE', 'Actual image size exceeds policy');
      if (Number(row.bytes) !== bytes.length) throw new MediaError(409, 'UPLOAD_SIZE_MISMATCH', 'Actual bytes differ from the reservation');
      if (row.content_type !== type || imageType(bytes) !== type) throw new MediaError(415, 'UNSUPPORTED_IMAGE_TYPE', 'Image bytes and declared type must match');
      const hash = contentHash(bytes);
      if (row.content_hash && row.content_hash !== hash) throw new MediaError(409, 'UPLOAD_MISMATCH', 'Original bytes cannot be changed');
      // Bytes are immutable and private. If COMMIT fails, an identical retry
      // can reuse the object; expiry cleanup will reclaim an abandoned object.
      await this.objects.put(row.object_key, bytes);
      await client.query(`UPDATE media.photo_reservations SET uploaded_bytes = $2,
        content_hash = $3, uploaded_at = COALESCE(uploaded_at, $4) WHERE id = $1`, [photo, bytes.length, hash, this.now()]);
    });
  }
```

**Language and syntax:** `Buffer` is Node byte data, not a JSON string. Typed parameters name each input. A promise completes after the operation. Database row locks serialize competing uploads and expiry work around the same reservation.

**Business logic and order:** Reservation allocates quota first. Upload validates owner, group, token, expected type and bytes before accepting private content. Completion commits submission and outgoing work. Repeating a completion with its idempotency key must not account quota twice.

**Before → after:** this task adds gateway upload and completion to its dependencies (Private storage). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Trace bytes from reserve() to upload(), complete(), and the outgoing photo job.

**Acceptance target:** Retry produces one job; quota restored. This is the target from planning, not a claim that every environment has passed.

## MO-A04 · Image worker

**Task goal:** Validate byte/pixel limits, remove EXIF and create thumbnails.

**Source:** [services/media/src/image-worker.ts](../../services/media/src/image-worker.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
  async process(job: PhotoJob) {
    await transaction(this.pool, async client => {
      // Match upload/expiry lock order. Two events for one photo, or two workers
      // handling a replay, cannot account quota or publish outcomes twice.
      await client.query('SELECT group_id FROM media.albums WHERE group_id=$1 FOR UPDATE', [job.data.groupId]);
      const found = await client.query('SELECT * FROM media.photo_reservations WHERE id=$1 AND group_id=$2 FOR UPDATE', [job.data.photoId, job.data.groupId]);
      if ((await client.query('SELECT 1 FROM media.worker_receipts WHERE event_id=$1', [job.id])).rowCount) return;
      if (!found.rowCount) throw new Error('Submitted photo unavailable');
      const row = found.rows[0];
      if (row.status === 'submitted') {
        const bytes = await this.objects.read(row.object_key);
        // Missing storage can be temporary; leave the message pending for retry.
        if (!bytes) throw new Error('Original unavailable');
        let rejection: string | undefined;
        let processed: Awaited<ReturnType<typeof processImage>> | undefined;
        try {
          if (bytes.length !== Number(row.uploaded_bytes) || contentHash(bytes) !== row.content_hash) throw new UnsafeImage('IMAGE_INTEGRITY');
          processed = await processImage(bytes, row.content_type);
```

**Language and syntax:** An async callback passed to transaction() runs with its database client. `return` inside that callback ends the callback early when a receipt exists. `FOR UPDATE` locks selected rows until transaction completion.

**Business logic and order:** The worker locks the album/reservation, checks a receipt, reads private original bytes, validates/decodes the image and writes approved variants. It commits visible status and outcome events together. A receipt prevents a repeated job from changing quota twice.

**Before → after:** this task adds image worker to its dependencies (Photo job fixture). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Run the same job twice and inspect receipts, used bytes and approved image metadata.

**Acceptance target:** Unsafe input stays private. This is the target from planning, not a claim that every environment has passed.

## MO-A05 · Album and download screens

**Task goal:** Build web/mobile picker, upload progress, album and authenticated content access.

**Source:** [packages/media-client/useAlbum.ts](../../packages/media-client/useAlbum.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
export function useAlbum(client:MediaClient,group:string,active=true){
  const [items,setItems]=useState<Photo[]>([]),[next,setNext]=useState<string>(),[error,setError]=useState('');
  const [busy,setBusy]=useState(false),[loading,setLoading]=useState(false),[progress,setProgress]=useState(0);
  const [source,setSource]=useState<Blob>(),[caption,setCaptionValue]=useState('');
  const lifetime=useRef(new AbortController()),revision=useRef(0),sending=useRef(false),attempt=useRef(newAttempt());
  const fail=useCallback((reason:unknown)=>{
    const status=(reason as {status?:number})?.status;
    if([401,403,404].includes(status??0)){setItems([]);setNext(undefined);setSource(undefined);attempt.current=newAttempt();}
    setError(reason instanceof Error?reason.message:'Please try again.');
  },[]);
  const refresh=useCallback(async(cursor?:string)=>{
    if(!active)return;const version=++revision.current;setLoading(true);
    try{const page=await client.list(group,cursor,lifetime.current.signal);if(version!==revision.current||lifetime.current.signal.aborted)return;
      setItems(current=>cursor?[...new Map([...current,...page.items].map(p=>[p.id,p])).values()]:page.items);setNext(page.nextCursor);setError('');
    }catch(e){if(version===revision.current&&!lifetime.current.signal.aborted)fail(e);}finally{if(version===revision.current)setLoading(false);}
  },[client,group,active,fail]);
  useEffect(()=>{setSource(undefined);attempt.current=newAttempt();},[client,group]);
  useEffect(()=>{
```

**Language and syntax:** A hook is a React function that uses state/effects to share behavior. Type imports disappear from emitted JavaScript. Effects clean up on group/account changes. A cursor is an opaque server marker for the next page, not a page number.

**Business logic and order:** The shared album hook loads pages and tracks pending photo states. Web and native renderers use the same Media client contract. Protected downloads fetch approved variants with current credentials; storage keys are not public download URLs.

**Before → after:** this task adds album and download screens to its dependencies (Membership RPC). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Upload a valid image, wait for processing and download its approved variant; then test a nonmember.

**Acceptance target:** Removed user cannot download. This is the target from planning, not a claim that every environment has passed.

## MO-A06 · Android background sharing

**Task goal:** Connect permissions, foreground/background adapter and stop to Location.

**Source:** [apps/mobile/features/location/controller.ts](../../apps/mobile/features/location/controller.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
  async start(group: string, seconds: number, background: boolean, consent: boolean) {
    if (!this.verifiedGateway) throw new Error('Verified Location integration is not available yet.');
    if (!consent || !Number.isInteger(seconds) || seconds < 60 || seconds > 28800 || !uuid.test(group)) {
      throw new Error('Confirm a group and sharing duration.');
    }
    if (this.busy || this.session || this.state === 'stop-pending') throw new Error('Stop the current share first.');
    this.busy = true;
    this.state = 'starting';
    this.requestedBackground = background;
    const version = ++this.generation;
    try {
      if (!await this.bridge.available() || !await this.bridge.requestPermission(background)) throw new Error('Location permission is required.');
      if (version !== this.generation) return;
      const created = await this.api.start(group, seconds);
      if (!uuid.test(created.id)) throw new Error('Invalid share response.');
      // Remember a server-created ID before validating lifetime so even an
      // invalid response can be cancelled without starting native collection.
      this.session = {group, share: created, background};
```

**Language and syntax:** `boolean` flags describe consent/background choices. Awaiting permission before starting avoids collecting location prematurely. try/finally guarantees cleanup even when network work fails. The native bridge isolates device APIs from business decisions.

**Business logic and order:** Sharing starts only after consent, appropriate permissions and a server-side share. Background permission is distinct from foreground permission. Stopping, logout and permission loss must dispose local tracking and stop the server share when possible.

**Before → after:** this task adds android background sharing to its dependencies (Pavi share API). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Explain the different outcomes for denied foreground permission, denied background permission and revoked login.

**Acceptance target:** Permission withdrawal stops collection. This is the target from planning, not a claim that every environment has passed.

## MO-A07 · Image and device evidence

**Task goal:** Time 10MB input on stated 4G profile; report preview and full-ready separately.

This is evidence, review or handoff work. It has no separate application handler, and is not automatically complete because A01–A06 have code.

**Required evidence:** N-06 result and network profile recorded.

Read [the integration record](05-integration.md), inspect the exact candidate commit and follow the affected tests. Record the command, result, remaining failures and reviewer. Do not turn a skipped device test or a fake mailbox into production evidence.

**Exercise:** explain one complete journey aloud, point to its source files and show one allowed and one denied result.

## MO-A08 · Review and demo support

**Task goal:** Review Pavi PRs, test clean install and fix media/mobile blockers.

This is evidence, review or handoff work. It has no separate application handler, and is not automatically complete because A01–A06 have code.

**Required evidence:** Web/mobile photo demo succeeds.

Read [the integration record](05-integration.md), inspect the exact candidate commit and follow the affected tests. Record the command, result, remaining failures and reviewer. Do not turn a skipped device test or a fake mailbox into production evidence.

**Exercise:** explain one complete journey aloud, point to its source files and show one allowed and one denied result.

## Integration addition · one mobile login

The normal mobile shell now passes its existing LoginController into [controllerMemberSession](../../apps/mobile/features/shell/member-session.ts). This adapter provides the small public identity/access contract consumed by Groups and Location. Read the [actual syntax and flow](05-integration.md#mobile-uses-its-existing-login-owner), then compare the adapter test with the actual-gateway mobile case. Circle-card rendering is injected separately from group business rules, so visual changes do not duplicate authorization or API logic.
