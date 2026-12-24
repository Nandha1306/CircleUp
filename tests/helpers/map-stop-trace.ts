import type { Page } from 'playwright-core';

/** Test-only timeline: counts and statuses, never tokens, member IDs or positions. */
export function createMapStopTrace() {
  const entries: Record<string, unknown>[] = [];
  const pending: Promise<void>[] = [];
  const pages = new Map<string, Page>();
  let started = 0;
  let ownerId = '';

  function record(viewer: string, type: string, detail: Record<string, unknown>) {
    if (started && entries.length < 500) {
      entries.push({ ms: Date.now() - started, viewer, type, ...detail });
    }
  }

  async function attach(page: Page, viewer: string) {
    pages.set(viewer, page);
    await page.exposeBinding('__circleUpStopTrace', (_source, value) => {
      record(viewer, 'render', value);
    });
    page.on('websocket', socket => socket.on('framereceived', frame => {
      if (!started) return;
      try {
        const event = JSON.parse(String(frame.payload));
        record(viewer, 'wss', { frame: event.type, kind: event.kind });
      } catch { /* Binary/non-JSON frames are not application events. */ }
    }));
    page.on('response', response => {
      if (!started || pending.length >= 100) return;
      const request = response.request();
      const path = new URL(response.url()).pathname;
      if (request.method() === 'DELETE' && /\/location\/shares\/[^/]+$/.test(path)) {
        record(viewer, 'stop-response', { status: response.status() });
      }
      if (request.method() !== 'GET' || !/\/location$/.test(path)) return;
      record(viewer, 'snapshot-headers', {
        status: response.status(), conditional: !!request.headers()['if-none-match'],
      });
      if (response.status() !== 200) return;
      pending.push(response.json().then(body => {
        const shares = Array.isArray(body.shares) ? body.shares : [];
        record(viewer, 'snapshot-body', {
          shares: shares.length,
          pins: Array.isArray(body.pins) ? body.pins.length : 0,
          ownerPresent: shares.some((share: { userId: string }) => share.userId === ownerId),
          points: shares.filter((share: { latestPoint?: unknown }) => !!share.latestPoint).length,
        });
      }).catch(() => record(viewer, 'snapshot-body-unavailable', {})));
    });
  }

  async function start(owner: string) {
    ownerId = owner;
    started = Date.now();
    for (const page of pages.values()) {
      await page.evaluate(() => {
        let previous = '';
        const report = () => {
          const markers = [...document.querySelectorAll('[data-group-marker]')];
          const value = {
            markers: markers.length,
            pins: markers.filter(marker => marker.textContent === 'P').length,
          };
          const next = JSON.stringify(value);
          if (next === previous) return;
          previous = next;
          void (window as unknown as {
            __circleUpStopTrace(value: { markers: number; pins: number }): Promise<void>;
          }).__circleUpStopTrace(value);
        };
        new MutationObserver(report).observe(document.body, { childList: true, subtree: true });
        report();
      });
    }
  }

  async function snapshot() {
    await Promise.all(pending);
    return entries;
  }

  return { attach, start, snapshot };
}
