export interface TimingEnvironment {
  platform: 'web' | 'android' | 'ios';
  deviceModel: string;
  osVersion: string;
  build: string;
  sourceKind: 'camera' | 'synthetic' | 'unverified';
  network: {
    kind: 'unrecorded' | 'measured-4g' | 'emulated-4g' | 'unshaped-local';
    uploadMbps: number | null;
    downloadMbps: number | null;
    rttMs: number | null;
    lossPercent: number | null;
  };
}
export type TimingPhase =
  | 'uploadAccepted' | 'completionAccepted' | 'processedReady'
  | 'thumbnailReceived' | 'previewVisible' | 'fullFileReceived';
export type TimingFailure = 'upload-failed' | 'download-failed' | 'preview-failed' | 'rejected' | 'aborted';
interface Sample {
  number: number;
  sourceBytes: number;
  start: number;
  environment: TimingEnvironment;
  phases: Partial<Record<TimingPhase, number>>;
  failures: TimingFailure[];
  probeStarted: boolean;
  signal?: AbortSignal;
}
const unknownEnvironment = (platform: TimingEnvironment['platform']): TimingEnvironment => ({
  platform,
  deviceModel: 'unrecorded',
  osVersion: 'unrecorded',
  build: 'unrecorded',
  sourceKind: 'unverified',
  network: {kind: 'unrecorded', uploadMbps: null, downloadMbps: null, rttMs: null, lossPercent: null},
});

// A single monotonic clock measures one uploader's end-to-end observation.
// No filenames, images, captions, user/group IDs or credentials enter exports.
export class PhotoTimings {
  enabled = false;
  private environment = unknownEnvironment('web');
  private attempts = new WeakMap<object, Sample>();
  private photos = new Map<string, Sample>();
  private samples: Sample[] = [];
  private serial = 0;
  constructor(private clock = () => performance.now()) {}

  enable(environment: TimingEnvironment) {
    // Copy only documented fields. Extra caller properties cannot leak into an
    // evidence file. Configuration describes observations; it cannot approve N-06.
    const label = (value: string) => String(value).slice(0, 80);
    const metric = (value: number | null) => value !== null && Number.isFinite(value) && value >= 0 ? value : null;
    this.environment = {
      platform: environment.platform, deviceModel: label(environment.deviceModel),
      osVersion: label(environment.osVersion), build: label(environment.build), sourceKind: environment.sourceKind,
      network: {
        kind: environment.network.kind, uploadMbps: metric(environment.network.uploadMbps),
        downloadMbps: metric(environment.network.downloadMbps), rttMs: metric(environment.network.rttMs),
        lossPercent: metric(environment.network.lossPercent),
      },
    };
    this.enabled = true;
  }

  begin(attempt: object, sourceBytes: number, signal?: AbortSignal) {
    if (!this.enabled || this.attempts.has(attempt)) return;
    if (!Number.isSafeInteger(sourceBytes) || sourceBytes <= 0) throw new Error('Invalid timing source bytes');
    // Bounded in-memory diagnostics. A long developer session cannot retain
    // an unbounded list; dropped samples are not presented as successful trials.
    if (this.samples.length >= 30) return;
    const sample: Sample = {
      number: ++this.serial, sourceBytes, start: this.clock(), environment: structuredCopy(this.environment),
      phases: {}, failures: [], probeStarted: false, signal,
    };
    this.attempts.set(attempt, sample);
    this.samples.push(sample);
    const aborted = () => {
      if (sample.phases.previewVisible === undefined || sample.phases.fullFileReceived === undefined) {
        if (!sample.failures.includes('aborted')) sample.failures.push('aborted');
      }
    };
    if (signal?.aborted) aborted();
    else signal?.addEventListener('abort', aborted, {once: true});
  }
  bind(attempt: object, photo: string) {
    const sample = this.attempts.get(attempt);
    if (sample) this.photos.set(photo, sample);
  }
  mark(photo: string, phase: TimingPhase) {
    const sample = this.photos.get(photo);
    if (!this.enabled || !sample || sample.signal?.aborted || sample.phases[phase] !== undefined) return;
    const elapsed = this.clock() - sample.start;
    if (!Number.isFinite(elapsed) || elapsed < 0) return;
    sample.phases[phase] = elapsed;
  }
  fail(photo: string, failure: TimingFailure) {
    const sample = this.photos.get(photo);
    if (sample && !sample.failures.includes(failure)) sample.failures.push(failure);
  }
  failAttempt(attempt: object) {
    const sample = this.attempts.get(attempt);
    if (sample && !sample.failures.includes('upload-failed')) sample.failures.push('upload-failed');
  }
  claimProbe(photo: string) {
    const sample = this.photos.get(photo);
    if (!this.enabled || !sample || sample.probeStarted || sample.signal?.aborted) return false;
    sample.probeStarted = true;
    return true;
  }
  signal(photo: string) { return this.photos.get(photo)?.signal; }

  report() {
    const rows = this.samples.map(sample => {
      const phases = {...sample.phases};
      const complete = phases.previewVisible !== undefined && phases.fullFileReceived !== undefined;
      return {
        sample: sample.number, sourceBytes: sample.sourceBytes,
        isTenDecimalMB: sample.sourceBytes === 10_000_000,
        observer: 'uploader' as const, environment: structuredCopy(sample.environment),
        timingsMs: phases, failures: [...sample.failures],
        result: complete ? (sample.failures.length ? 'completed-with-retries' : 'completed') : sample.failures.length ? 'failed-or-aborted' : 'incomplete',
        previewVisibleMs: phases.previewVisible ?? null,
        fullFileReadyMs: phases.fullFileReceived ?? null,
        acceptance: 'Pending' as const,
      };
    });
    const values = (phase: TimingPhase) => this.samples.flatMap(s => s.phases[phase] === undefined ? [] : [s.phases[phase]!]);
    return {
      schemaVersion: 1, generatedAt: new Date().toISOString(), criterion: 'N-06', acceptance: 'Pending',
      pendingReasons: ['Sponsor has not confirmed the 4G profile or acceptance endpoint', 'Android device/real-network evidence is still pending'],
      definitions: {
        start: 'Upload action begins, before reservation/authentication/network work; retry time is retained',
        preview: 'Thumbnail image load callback in the uploader UI',
        processedReady: 'First ready status observed; includes client polling delay',
        fullFileReady: 'Authenticated approved-file download body received by an automatic timing-only probe',
        probe: 'Adds concurrent download traffic in opt-in diagnostic mode; not the ordinary browsing workload',
      },
      sampleCount: rows.length,
      failedOrRetriedCount: rows.filter(row => row.failures.length > 0).length,
      incompleteCount: rows.filter(row => row.previewVisibleMs === null || row.fullFileReadyMs === null).length,
      previewMs: summarize(values('previewVisible')),
      fullFileReadyMs: summarize(values('fullFileReceived')),
      samples: rows,
    };
  }
}
function structuredCopy(value: TimingEnvironment): TimingEnvironment {
  return {...value, network: {...value.network}};
}
export function summarize(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (p: number) => sorted.length ? sorted[Math.ceil(sorted.length * p) - 1] : null;
  return {count: sorted.length, p50: percentile(0.5), p95: percentile(0.95), max: sorted.at(-1) ?? null};
}
export const photoTimings = new PhotoTimings();
export function enablePhotoTimings(
  platform: TimingEnvironment['platform'],
  build = 'unrecorded',
  osVersion = 'unrecorded',
) {
  photoTimings.enable({...unknownEnvironment(platform), build, osVersion});
}
