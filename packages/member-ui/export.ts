import React, { useEffect, useRef, useState } from 'react';
import type { SignInControls } from './SignIn';

/** The eight member-data services queried for an account export. */
export type ExportService =
  | 'identity'
  | 'groups'
  | 'location'
  | 'media'
  | 'notifications'
  | 'expenses'
  | 'calls'
  | 'events';

/** Origin URL (without trailing slash or /v1) for each owning service. */
export type ExportOrigins = Record<ExportService, string>;

/** Combined JSON document downloaded by a member. */
export interface MemberDataExport {
  exportedAt: string;
  format: 1;
  account: unknown;
  circles: unknown;
  location: unknown;
  photos: unknown;
  notifications: unknown;
  expenses: unknown;
  calls: unknown;
  events: unknown;
}

/** Options for collecting all eight export parts in parallel. */
export interface CollectMyDataOptions {
  origins: ExportOrigins;
  access(signal?: AbortSignal): Promise<string>;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  /** Web uses Identity's cookie transport for /v1/auth/export; mobile and default use Bearer. */
  platform?: 'web' | 'mobile';
}

const EXPORT_ERROR = 'Could not collect all your data. Please try again.';
const REQUEST_TIMEOUT_MS = 15_000;

const EXPORT_PARTS: readonly {
  service: ExportService;
  path: string;
  key: keyof Omit<MemberDataExport, 'exportedAt' | 'format'>;
}[] = [
  { service: 'identity', path: '/v1/auth/export', key: 'account' },
  { service: 'groups', path: '/v1/groups/export', key: 'circles' },
  { service: 'location', path: '/v1/location/export', key: 'location' },
  { service: 'media', path: '/v1/media/export', key: 'photos' },
  { service: 'notifications', path: '/v1/notifications/export', key: 'notifications' },
  { service: 'expenses', path: '/v1/expenses/export', key: 'expenses' },
  { service: 'calls', path: '/v1/calls/export', key: 'calls' },
  { service: 'events', path: '/v1/events/export', key: 'events' },
];

/** Build the download filename using the UTC calendar date. */
export function exportFileName(date: Date = new Date()): string {
  return `circleup-my-data-${date.toISOString().slice(0, 10)}.json`;
}

/** Fetch one service's export JSON with its own 15-second AbortController limit. */
async function fetchPart(
  send: typeof fetch,
  url: string,
  headers: Record<string, string>,
  credentials: RequestCredentials,
  signal: AbortSignal | undefined,
  controllers: AbortController[],
): Promise<unknown> {
  const controller = new AbortController();
  controllers.push(controller);

  const cancel = () => controller.abort();

  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) controller.abort();

  const timer = setTimeout(cancel, REQUEST_TIMEOUT_MS);

  try {
    if (controller.signal.aborted) {
      throw new Error(EXPORT_ERROR);
    }

    const response = await send(url, {
      method: 'GET',
      signal: controller.signal,
      credentials,
      cache: 'no-store',
      redirect: 'error',
      headers,
    });

    if (!response.ok) {
      throw new Error(EXPORT_ERROR);
    }

    const body: unknown = await response.json();

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error(EXPORT_ERROR);
    }

    if (controller.signal.aborted) {
      throw new Error(EXPORT_ERROR);
    }

    return body;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

/** Collect all eight export parts in parallel, failing completely if any part fails. */
export async function collectMyData(options: CollectMyDataOptions): Promise<MemberDataExport> {
  const controllers: AbortController[] = [];

  try {
    if (options.signal?.aborted) {
      throw new Error(EXPORT_ERROR);
    }

    const send = options.fetch ?? fetch;
    const token = await options.access(options.signal);

    if (!token || options.signal?.aborted) {
      throw new Error(EXPORT_ERROR);
    }

    const results = await Promise.all(
      EXPORT_PARTS.map(part => {
        const origin = options.origins[part.service].replace(/\/$/, '');
        const webIdentity = part.service === 'identity' && options.platform === 'web';

        // Identity requires X-CircleUp-Client and forbids mixing web cookies with a Bearer header.
        const headers: Record<string, string> = webIdentity
          ? { 'X-CircleUp-Client': 'web' }
          : {
              Authorization: `Bearer ${token}`,
              ...(part.service === 'identity' ? { 'X-CircleUp-Client': 'mobile' } : {}),
            };

        const credentials: RequestCredentials = webIdentity ? 'include' : 'omit';

        return fetchPart(send, origin + part.path, headers, credentials, options.signal, controllers);
      }),
    );

    if (options.signal?.aborted) {
      throw new Error(EXPORT_ERROR);
    }

    const data: Record<string, unknown> = {
      exportedAt: new Date().toISOString(),
      format: 1,
    };

    for (const [index, part] of EXPORT_PARTS.entries()) {
      data[part.key] = results[index];
    }

    return data as unknown as MemberDataExport;
  } catch {
    for (const controller of controllers) {
      controller.abort();
    }

    throw new Error(EXPORT_ERROR);
  }
}

/** Props for the shared Download my data control. */
export interface ExportDataProps extends Pick<SignInControls, 'Line' | 'Button'> {
  origins: ExportOrigins;
  access(signal?: AbortSignal): Promise<string>;
  save(data: MemberDataExport, fileName: string, signal: AbortSignal): Promise<void>;
  platform?: 'web' | 'mobile';
  fetch?: typeof fetch;
  current?(): boolean;
  sessionKey?: string | number;
}

/** Shared Download my data button, busy indicator, privacy notice and status line. */
export function ExportData({
  Line,
  Button,
  origins,
  access,
  save,
  platform,
  fetch: customFetch,
  current,
  sessionKey,
}: ExportDataProps) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const lifecycle = useRef(0);
  const activeController = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    lifecycle.current++;
    setBusy(false);
    setMessage('');

    return () => {
      lifecycle.current++;
      activeController.current?.abort();
      activeController.current = undefined;
    };
  }, [sessionKey]);

  /** Collect every part and pass the finished file to the platform save handler. */
  async function download() {
    if (busy) return;

    const generation = lifecycle.current;
    const controller = new AbortController();
    activeController.current = controller;
    setBusy(true);
    setMessage('');

    const isStillCurrent = () =>
      generation === lifecycle.current &&
      !controller.signal.aborted &&
      (!current || current());

    try {
      const data = await collectMyData({
        origins,
        access,
        fetch: customFetch,
        signal: controller.signal,
        platform,
      });

      if (!isStillCurrent()) return;

      const fileName = exportFileName();
      await save(data, fileName, controller.signal);

      if (isStillCurrent()) {
        setMessage('Your data file is ready.');
      }
    } catch (error) {
      if (isStillCurrent()) {
        setMessage(error instanceof Error ? error.message : EXPORT_ERROR);
      }
    } finally {
      if (activeController.current === controller) {
        activeController.current = undefined;
      }

      if (generation === lifecycle.current) {
        setBusy(false);
      }
    }
  }

  return React.createElement(
    React.Fragment,
    null,
    React.createElement(Line, {
      text: 'The file has your own data only. Photos are listed, not included. Keep it private.',
    }),
    React.createElement(Button, {
      label: busy ? 'Preparing download…' : 'Download my data',
      disabled: busy,
      press: () => {
        void download();
      },
    }),
    message ? React.createElement(Line, { text: message }) : null,
  );
}
