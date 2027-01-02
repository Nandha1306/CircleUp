import type { Page, Request, Worker } from 'playwright-core';
import type { Plugin } from 'vite';

type Viewer = 'owner' | 'guest';
type ResourceClass = 'style' | 'tile' | 'glyph' | 'sprite' | 'worker' | 'maplibre' | 'other';
type MapEvent = {
  viewer: Viewer;
  event: string;
  loaded?: boolean;
  styleLoaded?: boolean | null;
  tilesLoaded?: boolean;
  moving?: boolean;
  canvas?: { width: number; height: number };
  message?: string;
};
type PublicResourceKind = 'style' | 'tile' | 'glyph' | 'sprite' | 'metadata' | 'other';
type PublicResourceRequest = {
  requested: true;
  status?: number;
  finished: boolean;
  failed: boolean;
  pending: boolean;
  failure?: string;
  timing: Record<string, number>;
  cors?: Record<string, string>;
  tls?: {
    issuer?: string;
    protocol?: string;
    subjectName?: string;
    validFrom?: number;
    validTo?: number;
    serverIp?: string;
    serverPort?: number;
  };
};
type PublicResource = {
  viewer: Viewer;
  url: string;
  kind: PublicResourceKind;
  requests: PublicResourceRequest[];
};

const entryLimit = 3000;
const publicResourceLimit = 100;
const publicRequestsPerResourceLimit = 20;

function sanitize(value: string) {
  return value
    .replace(/https?:\/\/[^\s)]+/gi, '[url]')
    .replace(/\b[A-F0-9]{8}-(?:[A-F0-9]{4}-){3}[A-F0-9]{12}\b/gi, '[id]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[email]')
    .replace(/\b(?:bearer\s+)?[A-Za-z0-9_-]{24,}\b/gi, '[redacted]')
    .replace(/-?\d{1,3}\.\d{4,}\s*,\s*-?\d{1,3}\.\d{4,}/g, '[coordinate]')
    .slice(0, 500);
}

function classify(rawUrl: string): ResourceClass {
  let pathname = '';
  try { pathname = new URL(rawUrl).pathname.toLowerCase(); } catch { return 'other'; }
  if (/glyph|font/.test(pathname)) return 'glyph';
  if (/sprite/.test(pathname)) return 'sprite';
  if (/worker/.test(pathname)) return 'worker';
  if (/\/styles?\//.test(pathname) || /style\.json$/.test(pathname)) return 'style';
  if (/\.(?:pbf|mvt|png|webp|jpe?g)$/.test(pathname) || /\/\d+\/\d+\/\d+$/.test(pathname)) return 'tile';
  if (/maplibre|\.mjs$|\.js$|\.css$/.test(pathname)) return 'maplibre';
  return 'other';
}

function publicResource(rawUrl: string): { url: string; kind: PublicResourceKind } | undefined {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' || url.hostname !== 'tiles.openfreemap.org' ||
        url.username || url.password || url.search || url.hash) return undefined;
    const pathname = url.pathname.toLowerCase();
    const kind: PublicResourceKind = /glyph|font/.test(pathname) ? 'glyph'
      : /sprite/.test(pathname) ? 'sprite'
        : /\/styles?\//.test(pathname) ? 'style'
          : /\.(?:pbf|mvt|png|webp|jpe?g)$/.test(pathname) || /\/\d+\/\d+\/\d+$/.test(pathname) ? 'tile'
            : /metadata|\.json$/.test(pathname) ? 'metadata' : 'other';
    return { url: url.href, kind };
  } catch {
    return undefined;
  }
}

function requestTiming(request: Request): Record<string, number> {
  try {
    const timing = request.timing();
    const selected = ['startTime', 'domainLookupStart', 'domainLookupEnd', 'connectStart',
      'secureConnectionStart', 'connectEnd', 'requestStart', 'responseStart', 'responseEnd'];
    return Object.fromEntries(selected.flatMap(key => {
      const value = timing[key as keyof typeof timing];
      return typeof value === 'number' && Number.isFinite(value) ? [[key, value]] : [];
    }));
  } catch {
    return {};
  }
}

function selectedCorsHeaders(headers: Record<string, string>): Record<string, string> {
  const selected: Record<string, string> = {};
  for (const name of ['access-control-allow-origin', 'vary', 'content-type', 'content-length']) {
    const value = headers[name];
    if (value) selected[name] = value.slice(0, 300);
  }
  return selected;
}

function mapObserverSource() {
  return `
;(() => {
  const mapInstance = instance;
  const report = (event, detail) => {
    const canvas = mapInstance.getCanvas();
    // remove() clears the style before releasing WebGL; source queries need a live style.
    const hasStyle = Boolean(mapInstance.getStyle());
    const value = {
      event,
      loaded: mapInstance.loaded(),
      styleLoaded: hasStyle ? mapInstance.isStyleLoaded() : false,
      tilesLoaded: hasStyle ? mapInstance.areTilesLoaded() : false,
      moving: mapInstance.isMoving(),
      canvas: { width: canvas.width, height: canvas.height },
      ...(detail || {}),
    };
    try { window.__circleUpMapDiagnostic?.(value); } catch { /* Diagnostics never affect rendering. */ }
  };
  for (const name of ['style.load', 'load', 'styledata', 'sourcedata', 'dataloading', 'error', 'idle']) {
    mapInstance.on(name, event => report(name, name === 'error' ? { message: event?.error?.message || 'MapLibre error' } : undefined));
  }
  let rendered = false;
  mapInstance.on('render', () => {
    if (rendered) return;
    rendered = true;
    report('render:first');
  });
  const canvas = mapInstance.getCanvas();
  canvas.addEventListener('webglcontextlost', () => report('webglcontextlost'));
  canvas.addEventListener('webglcontextrestored', () => report('webglcontextrestored'));
  report('observer-attached');
})();`;
}

export function mapDiagnosticPlugin(): Plugin {
  const marker = 'map.current = instance;';
  return {
    name: 'test-map-loading-diagnostics',
    enforce: 'post',
    transform(code, id) {
      const sourcePath = id.split('?')[0].replace(/\\/g, '/');
      if (!sourcePath.endsWith('/packages/browser/GeographicMap.tsx') || !code.includes(marker)) return null;
      return code.replace(marker, marker + mapObserverSource());
    },
  };
}

export function createMapDiagnostics() {
  const events: MapEvent[] = [];
  const latestMapState = new Map<Viewer, Omit<MapEvent, 'viewer'>>();
  const consoleMessages: { viewer: Viewer; level: string; message: string }[] = [];
  const networkFailures: { viewer: Viewer; kind: 'failed' | 'http'; resource: ResourceClass; status?: number; message?: string }[] = [];
  const resourceCounts = new Map<Viewer, Record<ResourceClass, { requests: number; completed: number; failed: number; inFlight: number }>>();
  const pages = new Map<Viewer, Page>();
  const requestClasses = new WeakMap<Request, ResourceClass>();
  const finalizedRequests = new WeakSet<Request>();
  const workers = new Map<Viewer, number>();
  const publicResources = new Map<string, PublicResource>();
  const publicRequests = new WeakMap<Request, PublicResourceRequest>();
  const publicResponseDetails: Promise<void>[] = [];
  const countsFor = (viewer: Viewer) => {
    let counts = resourceCounts.get(viewer);
    if (!counts) {
      counts = Object.fromEntries(
        (['style', 'tile', 'glyph', 'sprite', 'worker', 'maplibre', 'other'] as ResourceClass[])
          .map(resource => [resource, { requests: 0, completed: 0, failed: 0, inFlight: 0 }]),
      ) as Record<ResourceClass, { requests: number; completed: number; failed: number; inFlight: number }>;
      resourceCounts.set(viewer, counts);
    }
    return counts;
  };

  async function attach(page: Page, viewer: Viewer) {
    pages.set(viewer, page);
    workers.set(viewer, 0);
    await page.exposeBinding('__circleUpMapDiagnostic', (_source, value: Omit<MapEvent, 'viewer'>) => {
      latestMapState.set(viewer, { ...value, message: value.message ? sanitize(value.message) : undefined });
      if (events.length < entryLimit) events.push({ ...value, viewer, message: value.message ? sanitize(value.message) : undefined });
    });
    page.on('console', message => {
      if ((message.type() === 'warning' || message.type() === 'error') && consoleMessages.length < entryLimit) {
        consoleMessages.push({ viewer, level: message.type(), message: sanitize(message.text()) });
      }
    });
    page.on('pageerror', error => {
      if (consoleMessages.length < entryLimit) consoleMessages.push({ viewer, level: 'pageerror', message: sanitize(error.message) });
    });
    page.on('worker', (worker: Worker) => {
      workers.set(viewer, (workers.get(viewer) ?? 0) + 1);
      worker.on('close', () => workers.set(viewer, Math.max(0, (workers.get(viewer) ?? 1) - 1)));
    });
    page.on('request', request => {
      const resource = classify(request.url());
      requestClasses.set(request, resource);
      const count = countsFor(viewer)[resource];
      count.requests++;
      count.inFlight++;
      const allowed = publicResource(request.url());
      if (!allowed) return;
      const key = viewer + ' ' + allowed.url;
      let publicEntry = publicResources.get(key);
      if (!publicEntry && publicResources.size < publicResourceLimit) {
        publicEntry = { viewer, url: allowed.url, kind: allowed.kind, requests: [] };
        publicResources.set(key, publicEntry);
      }
      if (!publicEntry || publicEntry.requests.length >= publicRequestsPerResourceLimit) return;
      const lifecycle: PublicResourceRequest = {
        requested: true,
        finished: false,
        failed: false,
        pending: true,
        timing: requestTiming(request),
      };
      publicEntry.requests.push(lifecycle);
      publicRequests.set(request, lifecycle);
    });
    page.on('response', response => {
      const resource = requestClasses.get(response.request()) ?? 'other';
      const publicLifecycle = publicRequests.get(response.request());
      if (publicLifecycle) {
        publicLifecycle.status = response.status();
        publicLifecycle.timing = requestTiming(response.request());
        publicLifecycle.cors = selectedCorsHeaders(response.headers());
        if (publicResponseDetails.length < entryLimit) {
          publicResponseDetails.push(Promise.all([response.securityDetails(), response.serverAddr()])
            .then(([security, address]) => {
              publicLifecycle.tls = {
                issuer: security?.issuer,
                protocol: security?.protocol,
                subjectName: security?.subjectName,
                validFrom: security?.validFrom,
                validTo: security?.validTo,
                serverIp: address?.ipAddress,
                serverPort: address?.port,
              };
            }).catch(() => {}));
        }
      }
      if (response.status() >= 400 && networkFailures.length < entryLimit) {
        networkFailures.push({ viewer, kind: 'http', resource, status: response.status() });
      }
    });
    page.on('requestfinished', request => {
      if (finalizedRequests.has(request)) return;
      finalizedRequests.add(request);
      const resource = requestClasses.get(request) ?? 'other';
      const count = countsFor(viewer)[resource];
      count.completed++;
      count.inFlight = Math.max(0, count.inFlight - 1);
      const publicLifecycle = publicRequests.get(request);
      if (publicLifecycle) {
        publicLifecycle.finished = true;
        publicLifecycle.pending = false;
        publicLifecycle.timing = requestTiming(request);
      }
    });
    page.on('requestfailed', request => {
      if (finalizedRequests.has(request)) return;
      finalizedRequests.add(request);
      const resource = requestClasses.get(request) ?? classify(request.url());
      const count = countsFor(viewer)[resource];
      count.failed++;
      count.inFlight = Math.max(0, count.inFlight - 1);
      const publicLifecycle = publicRequests.get(request);
      if (publicLifecycle) {
        publicLifecycle.failed = true;
        publicLifecycle.pending = false;
        publicLifecycle.failure = sanitize(request.failure()?.errorText ?? 'Request failed');
        publicLifecycle.timing = requestTiming(request);
      }
      if (networkFailures.length < entryLimit) {
        networkFailures.push({ viewer, kind: 'failed', resource, message: sanitize(request.failure()?.errorText ?? 'Request failed') });
      }
    });
  }

  async function snapshot() {
    await Promise.all(publicResponseDetails);
    const ui: Record<string, unknown> = {};
    for (const [viewer, page] of pages) {
      try {
        // Revocation can remove the section. A diagnostic must not wait for it to return.
        ui[viewer] = await page.evaluate(() => {
          const section = document.querySelector('section[aria-label="Group geographic map"]');
          if (!section) return { mapSectionPresent: false };
          const canvas = section.querySelector('canvas');
          const context = canvas?.getContext('webgl2');
          const rect = section.getBoundingClientRect();
          const canvasRect = canvas?.getBoundingClientRect();
          const intersectsViewport = rect.bottom > 0 && rect.right > 0 &&
            rect.top < window.innerHeight && rect.left < window.innerWidth;
          return {
            ariaBusy: section.getAttribute('aria-busy'),
            messages: Array.from(section.querySelectorAll('[role="status"], [role="alert"]'))
              .map(node => node.textContent?.slice(0, 300) ?? ''),
            viewport: { width: window.innerWidth, height: window.innerHeight },
            section: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, intersectsViewport },
            canvas: canvasRect ? { x: canvasRect.x, y: canvasRect.y, width: canvasRect.width, height: canvasRect.height } : null,
            webgl2: context ? {
              version: context.getParameter(context.VERSION),
              renderer: context.getParameter(context.RENDERER),
              contextLost: context.isContextLost(),
              errorCode: context.getError(),
            } : null,
          };
        });
      } catch {
        ui[viewer] = { mapSectionPresent: false };
      }
    }
    return {
      capturedAt: new Date().toISOString(),
      ui,
      latestMapState: Object.fromEntries(latestMapState),
      publicResources: [...publicResources.values()],
      events,
      resourceCounts: Object.fromEntries(resourceCounts),
      networkFailures,
      consoleMessages,
      liveWorkers: Object.fromEntries(workers),
    };
  }

  return { attach, snapshot };
}
