import {afterEach, describe, expect, it, vi} from 'vitest';
import {PhotoTimings, summarize, type TimingEnvironment} from '../packages/media-client/timing';
import {createMediaClient, newAttempt} from '../packages/media-client';

const environment: TimingEnvironment = {
  platform: 'web', deviceModel: 'desktop fixture', osVersion: 'unrecorded', build: 'test',
  sourceKind: 'synthetic',
  network: {kind: 'unshaped-local', uploadMbps: null, downloadMbps: null, rttMs: null, lossPercent: null},
};
const group = '00000000-0000-4000-8000-000000000003';
const id = '00000000-0000-4000-8000-000000000004';
const json = (body: unknown) => new Response(JSON.stringify(body));
afterEach(() => vi.unstubAllGlobals());

describe('Image timing evidence', () => {
  it('does nothing unless enabled and bounds retained samples', () => {
    const timing = new PhotoTimings(() => 0);
    timing.begin({}, 10_000_000);
    expect(timing.report().sampleCount).toBe(0);
    timing.enable(environment);
    for (let i = 0; i < 40; i++) timing.begin({}, 10_000_000);
    expect(timing.report().sampleCount).toBe(30);
  });

  it('keeps independent rendered-preview and full-body timings, retries and pending acceptance', () => {
    let now = 100;
    const timing = new PhotoTimings(() => now);
    timing.enable(environment);
    const attempt = {};
    timing.begin(attempt, 10_000_000);
    timing.bind(attempt, id);
    timing.failAttempt(attempt);
    now = 300;
    timing.begin(attempt, 10_000_000); // retry cannot reset the clock
    timing.mark(id, 'processedReady');
    timing.mark(id, 'thumbnailReceived');
    expect(timing.report().samples[0].previewVisibleMs).toBeNull();
    now = 400;
    timing.mark(id, 'previewVisible');
    now = 700;
    timing.mark(id, 'fullFileReceived');
    timing.mark(id, 'previewVisible'); // re-render cannot replace the first observation
    const report = timing.report();
    expect(report.samples[0]).toMatchObject({
      previewVisibleMs: 300, fullFileReadyMs: 600, isTenDecimalMB: true,
      result: 'completed-with-retries', failures: ['upload-failed'], acceptance: 'Pending',
    });
    expect(report.acceptance).toBe('Pending');
    expect(report.failedOrRetriedCount).toBe(1);
    expect(JSON.stringify(report)).not.toContain(id);
  });

  it('retains aborted/incomplete trials and blocks late marks/probes', () => {
    const timing = new PhotoTimings(() => 0);
    timing.enable(environment);
    const abort = new AbortController(), attempt = {};
    timing.begin(attempt, 1, abort.signal);
    timing.bind(attempt, id);
    abort.abort();
    timing.mark(id, 'previewVisible');
    expect(timing.claimProbe(id)).toBe(false);
    expect(timing.report()).toMatchObject({incompleteCount: 1, samples: [{failures: ['aborted']}]});
    const alreadyAborted = {};
    timing.begin(alreadyAborted, 1, abort.signal);
    expect(timing.report().samples[1].failures).toEqual(['aborted']);
  });

  it('does not mark zero-millisecond completed trials aborted, and deduplicates polling failures', () => {
    const timing = new PhotoTimings(() => 0), abort = new AbortController(), attempt = {};
    timing.enable(environment);
    timing.begin(attempt, 1, abort.signal);
    timing.bind(attempt, id);
    timing.mark(id, 'previewVisible');
    timing.mark(id, 'fullFileReceived');
    abort.abort();
    timing.fail(id, 'rejected');
    timing.fail(id, 'rejected');
    expect(timing.report().samples[0].failures).toEqual(['rejected']);
    expect(summarize([500, 100, 300])).toEqual({count: 3, p50: 300, p95: 500, max: 500});
    expect(summarize([])).toEqual({count: 0, p50: null, p95: null, max: null});
  });

  it('downloads once only for the tracked ready upload, with authenticated cancellation', async () => {
    const timing = new PhotoTimings(() => 0);
    timing.enable(environment);
    const attempt = {}, abort = new AbortController();
    timing.begin(attempt, 10_000_000, abort.signal);
    timing.bind(attempt, id);
    let probeSignal: AbortSignal | null | undefined;
    const transport = vi.fn<typeof fetch>(async (url, options) => {
      if (String(url).includes('/content?')) {
        probeSignal = options?.signal;
        return new Response(new Blob(['approved'], {type: 'image/webp'}), {headers: {'Content-Type': 'image/webp'}});
      }
      return json({items: [{id, status: 'ready'}]});
    });
    const client = createMediaClient('https://gateway.example/v1', async () => 'secret', transport, timing);
    await client.list(group);
    await vi.waitFor(() => expect(timing.report().samples[0].fullFileReadyMs).toBe(0));
    await client.list(group);
    expect(transport.mock.calls.filter(([url]) => String(url).includes('/content?'))).toHaveLength(1);
    expect(probeSignal).toBeInstanceOf(AbortSignal);
    expect(transport.mock.calls[1][1]).toMatchObject({headers: {Authorization: 'Bearer secret'}, cache: 'no-store'});
    expect(timing.report().samples[0].previewVisibleMs).toBeNull();
    expect(JSON.stringify(timing.report())).not.toContain('secret');
  });

  it('aborts an in-flight diagnostic download when the upload lifetime ends', async () => {
    const timing = new PhotoTimings(() => 0), lifetime = new AbortController(), attempt = {};
    timing.enable(environment);
    timing.begin(attempt, 10_000_000, lifetime.signal);
    timing.bind(attempt, id);
    let probeSignal: AbortSignal | null | undefined;
    const transport = vi.fn<typeof fetch>(async (url, options) => {
      if (!String(url).includes('/content?')) return json({items: [{id, status: 'ready'}]});
      probeSignal = options?.signal;
      return new Promise<Response>((_resolve, reject) => {
        probeSignal?.addEventListener('abort', () => reject(new Error('aborted')), {once: true});
      });
    });
    const client = createMediaClient('https://gateway.example/v1', async () => 'secret', transport, timing);
    await client.list(group);
    await vi.waitFor(() => expect(probeSignal).toBeDefined());
    lifetime.abort();
    await vi.waitFor(() => expect(timing.report().samples[0].failures).toContain('download-failed'));
    expect(probeSignal?.aborted).toBe(true);
    expect(timing.report().samples[0]).toMatchObject({fullFileReadyMs: null, failures: ['aborted', 'download-failed']});
  });

  it('retains upload failure and retry time through the real transport methods', async () => {
    let now = 0;
    const timing = new PhotoTimings(() => now);
    timing.enable(environment);
    class XHR {
      status = 204; upload = {}; onload?: () => void;
      open() {} setRequestHeader() {} send() { this.onload?.(); }
    }
    vi.stubGlobal('XMLHttpRequest', XHR);
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({photoId: id, uploadToken: 'private-upload-token', uploadUrl: `/v1/groups/${group}/photos/${id}/upload`}))
      .mockRejectedValueOnce(new Error('lost response'))
      .mockResolvedValueOnce(json({id, status: 'submitted'}));
    const client = createMediaClient('https://gateway.example/v1', async () => 'secret', transport, timing);
    const attempt = newAttempt(), blob = new Blob(['jpeg'], {type: 'image/jpeg'});
    await expect(client.upload(group, blob, '', attempt, () => {})).rejects.toThrow();
    now = 3000;
    await client.upload(group, blob, '', attempt, () => {});
    expect(timing.report().samples[0]).toMatchObject({timingsMs: {uploadAccepted: 0, completionAccepted: 3000}, failures: ['upload-failed']});
  });
});
