import React, { useEffect, useRef, useState } from 'react';
import type { SignInControls } from './SignIn';

/** Whether the signed-in member's account is waiting to be deleted. */
export type DeletionStatus = { scheduled: false } | { scheduled: true; eraseAt: string };

/** The four account-deletion calls. */
export interface DeletionApi {
  status(signal?: AbortSignal): Promise<DeletionStatus>;
  requestCode(signal?: AbortSignal): Promise<void>;
  schedule(code: string, signal?: AbortSignal): Promise<DeletionStatus>;
  cancel(signal?: AbortSignal): Promise<void>;
}

export interface DeletionApiOptions {
  origin: string;
  platform: 'web' | 'mobile';
  /** The signed-in member's own address; the confirmation code is sent there. */
  email: string;
  access(signal?: AbortSignal): Promise<string>;
  current?(): boolean;
  fetch?: typeof fetch;
}

const REQUEST_TIMEOUT_MS = 8_000;

const messages: Record<string, string> = {
  INVALID_OTP: 'That code is invalid or unavailable. Check it or request a new code.',
  RESEND_COOLDOWN: 'Wait before requesting another code.',
  DELETION_STARTED: 'Deletion has already started and cannot be cancelled.',
};

/** Words for the sign-in form after the server signed the member out everywhere. */
export function deletionNotice(eraseAt: string): string {
  return `You were signed out because your account will be deleted on ${new Date(eraseAt).toLocaleDateString()}. Sign in before then to keep it.`;
}

/** Whole days left before erasure, never below zero. */
export function daysLeft(eraseAt: string, now = Date.now()): number {
  return Math.max(0, Math.ceil((Date.parse(eraseAt) - now) / 86_400_000));
}

/** Show a known message instead of raw server text. */
function safeError(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';

  return messages[code] ?? 'That did not work. Please try again.';
}

/** Send one request at a time as the current member; no credential is stored here. */
export function createDeletionApi(options: DeletionApiOptions): DeletionApi {
  /** One Identity request with a time limit. */
  async function call(path: string, method: string, body?: object, signal?: AbortSignal) {
    const token = await options.access(signal);
    if (options.current && !options.current()) throw new Error('Session changed');

    const controller = new AbortController();
    const cancel = () => controller.abort();

    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) controller.abort();

    const timer = setTimeout(cancel, REQUEST_TIMEOUT_MS);

    try {
      if (controller.signal.aborted) throw new Error('Request cancelled');

      const send = options.fetch ?? fetch;
      const response = await send(options.origin.replace(/\/$/, '') + '/v1/auth/' + path, {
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
        const problem = await response.json().catch(() => undefined);

        throw Object.assign(new Error('Account deletion request failed.'), {
          code: problem?.code,
        });
      }

      return response.status === 204 || response.status === 202
        ? undefined
        : await response.json();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }

  /** Accept only the two shapes the server documents. */
  function checked(value: unknown): DeletionStatus {
    const status = value as DeletionStatus | undefined;

    if (status?.scheduled === false) return { scheduled: false };

    if (status?.scheduled === true && Number.isFinite(Date.parse(status.eraseAt))) {
      return { scheduled: true, eraseAt: status.eraseAt };
    }

    throw new Error('Invalid account deletion response');
  }

  return {
    status: async signal => checked(await call('deletion', 'GET', undefined, signal)),
    requestCode: async signal => {
      await call('otp/request', 'POST', { email: options.email }, signal);
    },
    schedule: async (code, signal) => checked(await call('deletion', 'POST', { code }, signal)),
    cancel: async signal => {
      await call('deletion', 'DELETE', undefined, signal);
    },
  };
}

/** Names of the circles this member still owns, which must be handed over first. */
export async function fetchOwnedCircles(
  origin: string,
  userId: string,
  access: () => Promise<string>,
  send: typeof fetch = fetch,
): Promise<string[]> {
  const response = await send(origin.replace(/\/$/, '') + '/v1/groups', {
    cache: 'no-store',
    redirect: 'error',
    headers: { Authorization: `Bearer ${await access()}` },
  });

  if (!response.ok) throw new Error('Circles unavailable');

  const { items } = (await response.json()) as {
    items: { name: string; ownerId: string; status: string }[];
  };

  return items
    .filter(circle => circle.ownerId === userId && circle.status !== 'disabled')
    .map(circle => circle.name);
}

/** Props for the shared Delete my account control. */
export interface DeleteAccountProps extends Pick<SignInControls, 'Line' | 'Button' | 'Field'> {
  api: DeletionApi;
  ownedCircles(): Promise<string[]>;
  /** Clear the local login; the server has already revoked it. */
  signedOut(notice: string): void;
  current?(): boolean;
  sessionKey?: string | number;
}

/** Schedule deletion with an emailed code, or keep an account that is waiting to be deleted. */
export function DeleteAccount({
  Line,
  Button,
  Field,
  api,
  ownedCircles,
  signedOut,
  current,
  sessionKey,
}: DeleteAccountProps) {
  const [status, setStatus] = useState<DeletionStatus>();
  const [confirming, setConfirming] = useState(false);
  const [code, setCode] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const lifecycle = useRef(0);
  const locked = useRef(false);
  const activeController = useRef<AbortController | undefined>(undefined);

  /** Run one action at a time and drop its answer after unmount or sign-out. */
  async function run(action: (signal: AbortSignal, alive: () => boolean) => Promise<void>) {
    if (locked.current) return;
    locked.current = true;

    const generation = lifecycle.current;
    const controller = new AbortController();
    activeController.current = controller;

    const alive = () =>
      generation === lifecycle.current && !controller.signal.aborted && (!current || current());

    setBusy(true);
    setMessage('');

    try {
      await action(controller.signal, alive);
    } catch (error) {
      if (alive()) setMessage(safeError(error));
    } finally {
      if (generation === lifecycle.current) {
        locked.current = false;
        setBusy(false);
      }
    }
  }

  /** Read whether a deletion is already scheduled. */
  function load() {
    return run(async (signal, alive) => {
      const value = await api.status(signal);
      if (alive()) setStatus(value);
    });
  }

  useEffect(() => {
    lifecycle.current++;
    locked.current = false;
    setStatus(undefined);
    setConfirming(false);
    setCode('');
    setUnderstood(false);
    void load();

    return () => {
      lifecycle.current++;
      activeController.current?.abort();
    };
  }, [sessionKey]);

  const line = (text: string) => React.createElement(Line, { key: text, text });

  const button = (label: string, press: () => void, disabled = busy) =>
    React.createElement(Button, { key: label, label, press, disabled });

  /** Owners are stopped before anything is explained or sent. */
  const start = () =>
    void run(async (_signal, alive) => {
      const names = await ownedCircles();
      if (!alive()) return;

      if (names.length) {
        setMessage(`You own: ${names.join(', ')}. Hand over these circles first, then try again.`);
        return;
      }

      setConfirming(true);
    });

  const sendCode = () =>
    void run(async (signal, alive) => {
      await api.requestCode(signal);
      if (alive()) setMessage('Code sent. Check your email.');
    });

  const schedule = () =>
    void run(async (signal, alive) => {
      const value = await api.schedule(code, signal);

      // No session check here: the server has just revoked this login on purpose.
      if (value.scheduled && !signal.aborted && alive()) signedOut(deletionNotice(value.eraseAt));
    });

  const keep = () =>
    void run(async (signal, alive) => {
      await api.cancel(signal);
      if (!alive()) return;

      setStatus({ scheduled: false });
      setMessage('Your account will be kept.');
    });

  let controls: React.ReactNode[];

  if (!status) {
    controls = busy ? [] : [button('Check account deletion', () => void load())];
  } else if (status.scheduled) {
    controls = [
      line(`${daysLeft(status.eraseAt)} days left.`),
      line(`Your account will be deleted on ${new Date(status.eraseAt).toLocaleDateString()}.`),
      button('Keep my account', keep),
    ];
  } else if (!confirming) {
    controls = [button('Delete my account', start)];
  } else {
    controls = [
      line('You will be signed out everywhere.'),
      line('You have 7 days to change your mind by signing in. After that it cannot be undone.'),
      line('Your messages, photos, poll votes and event replies are removed.'),
      line('Shared expenses and events you created stay, without your name.'),
      line('Download your data first if you want a copy.'),
      button(understood ? 'You understand (press to undo)' : 'I understand', () => setUnderstood(!understood)),
      button('Send code to my email', sendCode),
      React.createElement(Field, { key: 'code', label: 'Deletion code', value: code, change: setCode }),
      button('Delete my account in 7 days', schedule, busy || !understood || !/^\d{6}$/.test(code)),
      button('Keep my account', () => {
        setConfirming(false);
        setUnderstood(false);
        setCode('');
        setMessage('');
      }),
    ];
  }

  return React.createElement(React.Fragment, null, ...controls, message ? line(message) : null);
}
