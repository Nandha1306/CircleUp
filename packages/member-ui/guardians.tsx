import React, { useEffect, useRef, useState } from 'react';
import type { SignInControls } from './SignIn';
import { InlineDetailPanel, type DetailPanelComponent } from './DetailPanel';

export interface GuardianLinkView {
  id: string;
  status: 'PENDING' | 'ACTIVE';
  createdAt: string;
  expiresAt?: string;
  email?: string;
  displayName?: string;
  child?: { id?: string; displayName: string; email: string };
  /** A teen's waiting request that would take over this approved link. */
  replacesId?: string;
  /** A parent's own waiting handover of this link. */
  replacement?: { id: string; email: string; expiresAt: string };
}
export interface GuardianshipOverview {
  accountState: 'ACTIVE' | 'WAITING_FOR_PARENT';
  guardians: GuardianLinkView[];
  requests: GuardianLinkView[];
  children: GuardianLinkView[];
}
export interface GuardianApi {
  overview(signal?: AbortSignal): Promise<GuardianshipOverview>;
  request(email: string, signal?: AbortSignal): Promise<void>;
  replace(id: string, email: string, signal?: AbortSignal): Promise<void>;
  decide(
    id: string,
    decision: 'accept' | 'decline',
    consentVersion?: 'v1',
    signal?: AbortSignal,
  ): Promise<void>;
  end(id: string, signal?: AbortSignal): Promise<void>;
  checkApproval(signal?: AbortSignal): Promise<GuardianshipOverview>;
}
export interface GuardianApiOptions {
  origin: string;
  platform: 'web' | 'mobile';
  access(signal?: AbortSignal): Promise<string>;
  refresh(signal?: AbortSignal): Promise<void>;
  current?(): boolean;
  unauthorized?(): void;
}

/** Check the server's parent-link details before showing them. */
function validOverview(value: unknown): value is GuardianshipOverview {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const data = value as GuardianshipOverview;

  /** Check that a value is a full ID. */
  const uuid = (id: unknown) =>
    typeof id === 'string' &&
    id.length === 36 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

  const date = (text: unknown) => typeof text === 'string' && Number.isFinite(Date.parse(text));

  const email = (text: unknown) =>
    typeof text === 'string' && text.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);

  const name = (text: unknown) =>
    typeof text === 'string' && text.trim().length > 0 && text.length <= 80;

  /** Check one parent or child link. */
  const link = (item: GuardianLinkView) =>
    Boolean(
      item &&
        uuid(item.id) &&
        (item.status === 'PENDING' || item.status === 'ACTIVE') &&
        date(item.createdAt) &&
        (item.expiresAt === undefined || date(item.expiresAt)),
    );

  return (
    (data.accountState === 'ACTIVE' || data.accountState === 'WAITING_FOR_PARENT') &&
    Array.isArray(data.guardians) &&
    data.guardians.every(
      item =>
        link(item) &&
        email(item.email) &&
        (item.displayName === undefined || name(item.displayName)) &&
        (item.replacesId === undefined || uuid(item.replacesId)),
    ) &&
    Array.isArray(data.requests) &&
    data.requests.every(
      item =>
        link(item) &&
        item.status === 'PENDING' &&
        item.child &&
        name(item.child.displayName) &&
        email(item.child.email),
    ) &&
    Array.isArray(data.children) &&
    data.children.every(
      item =>
        link(item) &&
        item.status === 'ACTIVE' &&
        item.child &&
        uuid(item.child.id) &&
        name(item.child.displayName) &&
        email(item.child.email) &&
        (item.replacement === undefined ||
          Boolean(
            item.replacement &&
              uuid(item.replacement.id) &&
              email(item.replacement.email) &&
              date(item.replacement.expiresAt),
          )),
    )
  );
}

const messages: Record<string, string> = {
  PARENT_NOT_NEEDED: 'An adult account does not need a parent link.',
  OWN_EMAIL: 'Enter your parent’s email, not your own.',
  LINK_LIMIT_REACHED: 'You can have at most two parent links or open requests.',
  TOO_MANY_REQUESTS: 'Try another parent request tomorrow.',
  ADULT_REQUIRED: 'A parent must be 18 or older.',
  LINK_CLOSED: 'This request is no longer open. Refresh to see current requests.',
  PARENT_ONLY: 'Only the parent can end an approved link.',
  CONSENT_REQUIRED: 'Review and confirm the consent statement before accepting.',
  LINK_NOT_FOUND: 'This request is no longer available.',
  LINK_EXISTS: 'A link or request is already open. Refresh to see it.',
  INVALID_SESSION: 'Your session ended. Sign in again.',
};

/** Show a known message instead of raw server text. */
function safeError(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
  return (
    messages[code] ??
    (error && typeof error === 'object' && 'status' in error && error.status === 401
      ? messages.INVALID_SESSION
      : 'Parent-link request failed. Try again.')
  );
}

/** Show the last day of a request in the reader's own date format. */
const expires = (at?: string) => (at ? ` · expires ${new Date(at).toLocaleDateString()}` : '');

/** Inject the owning session's credentials; the client never stores or persists them. */
export function createGuardianApi(options: GuardianApiOptions): GuardianApi {
  /** Send one request as the current member, with a time limit. */
  async function call(path: string, method = 'GET', body?: object, signal?: AbortSignal) {
    const token = await options.access(signal);
    if (options.current && !options.current()) throw new Error('Session changed');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) controller.abort();
    const timer = setTimeout(cancel, 8000);

    try {
      if (controller.signal.aborted) throw new Error('Request cancelled');

      const response = await fetch(options.origin.replace(/\/$/, '') + '/v1/auth/' + path, {
        method,
        signal: controller.signal,
        cache: 'no-store',
        redirect: 'error',
        credentials: options.platform === 'web' ? 'include' : 'omit',
        headers: {
          'X-CircleUp-Client': options.platform,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(options.platform === 'mobile' ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });

      if (!response.ok) {
        let code: string | undefined;

        try {
          const problem = await response.json();
          code = problem.code ?? problem.error?.code;
        } catch {
          /* Use a stable generic message. */
        }

        if (
          response.status === 401 &&
          !controller.signal.aborted &&
          (!options.current || options.current())
        )
          options.unauthorized?.();
        throw Object.assign(new Error('Parent-link request failed.'), {
          status: response.status,
          code,
        });
      }

      const result = response.status === 204 ? undefined : await response.json();
      if (controller.signal.aborted) throw new Error('Request cancelled');
      if (options.current && !options.current()) throw new Error('Session changed');
      return result;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }

  return {
    overview: async signal => {
      const result = await call('guardianship', 'GET', undefined, signal);
      if (!validOverview(result)) throw new Error('Invalid parent-link response');
      return result;
    },
    request: async (email, signal) => {
      await call('guardian-links', 'POST', { email }, signal);
    },
    replace: async (id, email, signal) => {
      await call(
        `guardian-links/${encodeURIComponent(id)}/replacement`,
        'POST',
        { email },
        signal,
      );
    },
    decide: async (id, decision, consentVersion, signal) => {
      await call(
        `guardian-links/${encodeURIComponent(id)}/decision`,
        'POST',
        { decision, ...(consentVersion ? { consentVersion } : {}) },
        signal,
      );
    },
    end: async (id, signal) => {
      await call(`guardian-links/${encodeURIComponent(id)}`, 'DELETE', undefined, signal);
    },
    checkApproval: async signal => {
      if (options.current && !options.current()) throw new Error('Session changed');
      const overview = await call('guardianship', 'GET', undefined, signal);
      if (!validOverview(overview)) throw new Error('Invalid parent-link response');

      if (overview.accountState === 'ACTIVE') {
        if (options.current && !options.current()) throw new Error('Session changed');
        await options.refresh(signal);
        if (options.current && !options.current()) throw new Error('Session changed');
      }

      return overview;
    },
  };
}

/** Let children ask for a parent's approval and parents manage linked children. */
export function ParentLinking({
  api,
  waiting,
  Line,
  Field,
  Button,
  onActivated,
  waitingFrame,
  Panel = InlineDetailPanel,
}: SignInControls & {
  api: GuardianApi;
  waiting: boolean;
  onActivated?(): void;
  waitingFrame?(content: React.ReactNode, step: 'parent' | 'approval'): React.ReactNode;
  Panel?: DetailPanelComponent;
}) {
  const [data, setData] = useState<GuardianshipOverview>();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [confirming, setConfirming] = useState<string>();
  const [consented, setConsented] = useState<string>();
  const [addingParent, setAddingParent] = useState(false);
  const [handingOver, setHandingOver] = useState<string>();
  const [reviewingRequest, setReviewingRequest] = useState<string>();
  const [viewHandover, setViewHandover] = useState<string>();
  const [newParent, setNewParent] = useState('');
  const epoch = useRef(0);
  const lifecycle = useRef(0);
  const locked = useRef(false);
  const activeController = useRef<AbortController | undefined>(undefined);

  /** Load the latest links and ignore replies from an older request. */
  const load = async (signal?: AbortSignal) => {
    const id = ++epoch.current;

    try {
      const result = waiting ? await api.checkApproval(signal) : await api.overview(signal);
      if (id !== epoch.current || signal?.aborted) return;
      setData(result);
      if (result.accountState === 'ACTIVE') onActivated?.();
    } catch (error) {
      if (id === epoch.current && !signal?.aborted) {
        if (
          error &&
          typeof error === 'object' &&
          'status' in error &&
          (error.status === 401 || error.status === 403)
        )
          setData(undefined);
        setMessage(safeError(error));
      }
    }
  };

  useEffect(() => {
    lifecycle.current++;
    const controller = new AbortController();
    activeController.current = controller;
    void load(controller.signal);

    return () => {
      controller.abort();
      activeController.current?.abort();
      epoch.current++;
      lifecycle.current++;
    };
  }, [api, waiting]);

  /** Run one action at a time, then reload the links. */
  const run = async (
    action: (signal: AbortSignal) => Promise<void>,
    explain: (error: unknown) => string = safeError,
  ) => {
    if (locked.current) return;
    locked.current = true;
    const controller = new AbortController();
    activeController.current = controller;
    const active = lifecycle.current;
    setBusy(true);
    setMessage('');

    try {
      await action(controller.signal);
      if (active !== lifecycle.current || controller.signal.aborted) return;
      await load(controller.signal);
    } catch (error) {
      if (active === lifecycle.current && !controller.signal.aborted) {
        if (
          error &&
          typeof error === 'object' &&
          'status' in error &&
          (error.status === 401 || error.status === 403)
        )
          setData(undefined);
        setMessage(explain(error));
      }
    } finally {
      locked.current = false;
      if (active === lifecycle.current) setBusy(false);
    }
  };

  // Used by a waiting teen and by an approved teen who adds a second parent.
  const requestForm = (
    <>
      <Field label="Parent email" value={email} change={setEmail} />
      <Button
        label="Save parent request"
        disabled={busy}
        press={() =>
          void run(async signal => {
            await api.request(email, signal);
            if (!signal.aborted) {
              setAddingParent(false);
              setMessage('Request saved. Ask your parent to sign in with that email.');
            }
          })
        }
      />
    </>
  );

  // A waiting handover does not use up the second parent's place.
  const parentCount = data?.guardians.filter(item => !item.replacesId).length;

  if (waiting) {
    const content = (
      <>
        <Line text="Parent approval is needed before you can use CircleUp." />
        {!data && !message && <Line text="Loading parent links…" />}
        <Line text="No invitation email is sent. Ask your parent to sign in with the email address you enter here." />
        {data?.guardians.map(item => (
          <React.Fragment key={item.id}>
            <Line
              text={`Parent request: ${item.email || 'email saved'} (${item.status})${expires(item.expiresAt)}`}
            />
            {item.status === 'PENDING' && (
              <Button
                label="Cancel pending request"
                disabled={busy}
                press={() => void run(signal => api.end(item.id, signal))}
              />
            )}
          </React.Fragment>
        ))}
        {(parentCount === 0 || addingParent) && requestForm}
        {parentCount !== undefined && parentCount > 0 && parentCount < 2 && !addingParent && <Button
          label="Add another parent" disabled={busy} press={() => setAddingParent(true)} />}
        <Button label="Check approval" disabled={busy} press={() => void run(async () => {})} />
        {data?.guardians.length === 0 && <Line text="No open parent requests yet." />}
        {message && <Line text={message} />}
      </>
    );
    return waitingFrame ? waitingFrame(content, data?.guardians.some(item => item.status === 'PENDING') ? 'approval' : 'parent') : content;
  }
  return (
    <>
      <Line text="Parent links" />
      <Button label="Refresh parent links" disabled={busy} press={() => void run(async () => {})} />
      {!data && <Line text={message || 'Loading parent links…'} />}
      {data &&
        data.guardians.length === 0 &&
        data.requests.length === 0 &&
        data.children.length === 0 && <Line text="No open parent requests or links." />}
      {data?.requests.map(item => {
        const review = <>
          <Line text="By accepting, I confirm I am this teen’s parent or legal guardian and consent to their use of CircleUp under the parent-link policy (v1)." />
          <Button
            label={
              consented === item.id ? 'Consent acknowledged' : 'I agree to this consent statement'
            }
            disabled={busy || consented === item.id}
            press={() => setConsented(item.id)}
          />
          {consented === item.id && (
            <Button
              label="Accept request"
              disabled={busy}
              press={() => void run(signal => api.decide(item.id, 'accept', 'v1', signal))}
            />
          )}
          <Button
            label="Decline request"
            disabled={busy}
            press={() => void run(signal => api.decide(item.id, 'decline', undefined, signal))}
          />
        </>;
        return <React.Fragment key={item.id}>
          <Line text={`Request from ${item.child?.displayName || item.child?.email || 'a teen'}${expires(item.expiresAt)}`} />
          {Panel === InlineDetailPanel ? review : <>
            <Button label="Review parent request" disabled={busy} press={() => {
              setConsented(undefined);
              setReviewingRequest(item.id);
            }} />
            {reviewingRequest === item.id && <Panel title="Review parent request" open onClose={() => {
              if (!busy) { setReviewingRequest(undefined); setConsented(undefined); }
            }}>{review}{message && <Line text={message} />}</Panel>}
          </>}
        </React.Fragment>;
      })}
      {data?.guardians.map(item => (
        <React.Fragment key={item.id}>
          <Line text={`Parent: ${item.displayName || item.email || 'linked'} (${item.status})`} />
          {item.replacesId && (
            <Line text="This request would replace one of your current parents." />
          )}
          {item.status === 'PENDING' && (
            <Button
              label="Cancel pending request"
              disabled={busy}
              press={() => void run(signal => api.end(item.id, signal))}
            />
          )}
        </React.Fragment>
      ))}
      {/* The server lists parents only for under-18s, and allows at most two. */}
      {parentCount === 1 && (
        <>
          <Line text="Add a second parent. No email is sent; ask them to sign in with this address." />
          {requestForm}
        </>
      )}
      {data?.children.map(item => (
        <React.Fragment key={item.id}>
          <Line
            text={`Child: ${item.child?.displayName || item.child?.email || 'linked'} (${item.status})`}
          />
          <Line text="Ending this link may sign the child out and require parent approval again." />
          <Button
            label={confirming === item.id ? 'Confirm end parent link' : 'End parent link'}
            disabled={busy}
            press={() => {
              if (confirming === item.id) {
                setConfirming(undefined);
                void run(signal => api.end(item.id, signal));
              } else setConfirming(item.id);
            }}
          />
          {confirming === item.id && <Button label="Keep parent link" disabled={busy} press={() => setConfirming(undefined)} />}
          {item.replacement ? (
            Panel === InlineDetailPanel ? <>
              <Line text={`Waiting for ${item.replacement.email} to accept`} />
              <Button
                label="Cancel handover"
                disabled={busy}
                press={() => void run(signal => api.end(item.replacement!.id, signal))}
              />
            </> : <>
              <Button label="View pending handover" disabled={busy} press={() => setViewHandover(item.id)} />
              {viewHandover === item.id && <Panel title="Pending handover" open onClose={() => {
                if (!busy) setViewHandover(undefined);
              }}>
                <Line text={`Waiting for ${item.replacement.email} to accept`} />
                <Line text="You stay linked until the new parent accepts." />
                {message && <Line text={message} />}
                <Button label="Cancel handover" disabled={busy} press={() => void run(signal => api.end(item.replacement!.id, signal))} />
              </Panel>}
            </>
          ) : <>
            {(Panel !== InlineDetailPanel || handingOver !== item.id) && <Button
              label="Hand over to another parent"
              disabled={busy}
              press={() => {
                setNewParent('');
                setMessage('');
                setHandingOver(item.id);
              }}
            />}
            {handingOver === item.id && <Panel title="Hand over to another parent" open onClose={() => {
              if (!busy) { setHandingOver(undefined); setNewParent(''); }
            }}>
              <Field label="New parent email" value={newParent} change={setNewParent} disabled={busy} />
              <Line text="You stay linked until the new parent accepts." />
              {message && <Line text={message} />}
              <Button
                label="Send handover request"
                disabled={busy}
                press={() =>
                  void run(
                    async signal => {
                      await api.replace(item.id, newParent, signal);
                      if (signal.aborted) return;
                      setHandingOver(undefined);
                      setNewParent('');
                      setMessage('Request saved. Ask the new parent to sign in with that email.');
                    },
                    error =>
                      error && typeof error === 'object' && 'code' in error &&
                      error.code === 'OWN_EMAIL'
                        ? 'Enter the new parent’s email, not yours or your child’s.'
                        : safeError(error),
                  )
                }
              />
              <Button label="Cancel handover form" disabled={busy} press={() => {
                setHandingOver(undefined);
                setNewParent('');
              }} />
            </Panel>}
          </>}
        </React.Fragment>
      ))}
      {message && <Line text={message} />}
    </>
  );
}
