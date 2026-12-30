import type { MemberSessionAccess } from '../member-ui/session';

export type Poll = {
  id: string;
  question: string;
  closesAt: string;
  createdAt: string;
  state: 'open' | 'expired' | 'closed';
  options: { id: string; label: string; votes: number }[];
  totalVotes: number;
  myOptionId: string | null;
  closedAt?: string;
  result?: 'winner' | 'tie' | 'no_votes';
  winnerOptionId?: string | null;
  tiedOptionIds?: string[];
};
export type PollInput = {
  question: string;
  options: string[];
  closesAt: string;
};
export type Draft = {
  question: string;
  options: string[];
  date: string;
  time: string;
};
export const emptyDraft = (): Draft => ({ question: '', options: ['', ''], date: '', time: '' });

export function buildPollInput(draft: Draft, now = Date.now()): PollInput {
  const question = draft.question.trim();
  const options = draft.options.map(value => value.trim());
  if (!question || question.length > 200 || question.includes('\0')) {
    throw new Error('Enter a question of up to 200 characters.');
  }
  if (options.length < 2 || options.length > 10 ||
      options.some(value => !value || value.length > 120 || value.includes('\0'))) {
    throw new Error('Enter 2 to 10 options of up to 120 characters each.');
  }
  if (new Set(options.map(value => value.normalize('NFKC').toLowerCase())).size !== options.length) {
    throw new Error('Options must be different.');
  }
  if (!/^\d{4}-\d\d-\d\d$/.test(draft.date) || !/^\d\d:\d\d$/.test(draft.time)) {
    throw new Error('Enter a valid local date and time.');
  }
  const [year, month, day] = draft.date.split('-').map(Number);
  const [hour, minute] = draft.time.split(':').map(Number);
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(hour, minute, 0, 0);
  if (year < 1 || date.getFullYear() !== year || date.getMonth() !== month - 1 ||
      date.getDate() !== day || date.getHours() !== hour || date.getMinutes() !== minute) {
    throw new Error('Enter a valid local date and time.');
  }
  if (date.getTime() <= now) throw new Error('The closing time must be in the future.');
  const closesAt = date.toISOString();
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(closesAt)) {
    throw new Error('Enter a valid local date and time.');
  }
  return { question, options, closesAt };
}

export function pollStatus(poll: Poll, now = Date.now()): string {
  if (poll.state === 'closed') {
    if (poll.result === 'no_votes') return 'No votes';
    if (poll.result === 'tie') {
      const labels = poll.options.filter(option => poll.tiedOptionIds?.includes(option.id)).map(option => option.label);
      return 'Tie' + (labels.length ? ' · ' + labels.join(', ') : '');
    }
    const winner = poll.options.find(option => option.id === poll.winnerOptionId);
    return winner ? 'Winner · ' + winner.label : 'Final results unavailable';
  }
  return poll.state === 'expired' || Date.parse(poll.closesAt) <= now ? 'Waiting for final results' : 'Open';
}

/** The result of a closed poll in a few words; nothing while it is open or unknown. */
export function pollHeadline(poll: Poll, verb: 'wins' | 'won' = 'wins'): string | undefined {
  if (poll.state !== 'closed') return;
  if (poll.result === 'tie') return 'It’s a tie';
  if (poll.result === 'no_votes') return 'Nobody voted';
  const winner = poll.options.find(option => option.id === poll.winnerOptionId);
  return winner && `${winner.label} ${verb}`;
}

/** The same question and options for a new poll; the closing time is entered again. */
export const draftFrom = (poll: Poll): Draft =>
  ({ question: poll.question, options: poll.options.map(option => option.label), date: '', time: '' });

export function canVote(poll: Poll, now = Date.now()) {
  return poll.state === 'open' && Number.isFinite(Date.parse(poll.closesAt)) && Date.parse(poll.closesAt) > now;
}

export function mergePolls(previous: Poll[], incoming: Poll[]) {
  const result = [...previous];
  const positions = new Map(result.map((item, index) => [item.id, index]));
  for (const item of incoming) {
    const index = positions.get(item.id);
    if (index === undefined) {
      positions.set(item.id, result.length);
      result.push(item);
    } else result[index] = item;
  }
  return result;
}

export class PollRequestError extends Error {
  constructor(public status: number, public credential = false) { super('Poll request failed'); }
}

export function createPollApi({ origin, groupId, session, fetch: send }: {
  origin: string; groupId: string; session: MemberSessionAccess; fetch?: typeof fetch;
}) {
  const base = origin + '/v1/groups/' + encodeURIComponent(groupId) + '/polls';
  async function request<T>(path: string, method: string, body?: object, key?: string, signal?: AbortSignal): Promise<T> {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const timer = setTimeout(cancel, 10000);
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    try {
      let token: string;
      try {
        token = await session.access(controller.signal);
      } catch (error) {
        if (controller.signal.aborted) throw new Error('Request cancelled');
        const status = typeof error === 'object' && error !== null && 'status' in error
          ? error.status : undefined;
        if (status === 401 || status === 403) throw new PollRequestError(status, true);
        throw new Error('Poll session unavailable');
      }
      if (controller.signal.aborted) throw new Error('Request cancelled');
      const response = await (send ?? fetch)(base + path, {
        method, signal: controller.signal, credentials: 'omit', cache: 'no-store',
        headers: {
          Authorization: 'Bearer ' + token,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(key ? { 'Idempotency-Key': key } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) throw new PollRequestError(response.status);
      return await response.json() as T;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }
  const path = (id: string) => '/' + encodeURIComponent(id);
  return {
    list: (cursor?: string, signal?: AbortSignal) =>
      request<{ items: Poll[]; nextCursor?: string }>('?limit=25' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), 'GET', undefined, undefined, signal),
    detail: (id: string, signal?: AbortSignal) => request<Poll>(path(id), 'GET', undefined, undefined, signal),
    create: (input: PollInput, key: string, signal?: AbortSignal) => request<Poll>('', 'POST', input, key, signal),
    vote: (id: string, optionId: string, key: string, signal?: AbortSignal) =>
      request<Poll>(path(id) + '/vote', 'PUT', { optionId }, key, signal),
    close: (id: string, key: string, signal?: AbortSignal) =>
      request<Poll>(path(id) + '/close', 'POST', undefined, key, signal),
  };
}

export function pollError(error: unknown, closing = false) {
  if (error instanceof PollRequestError) {
    if (error.status === 401) return 'Your session has expired. Sign in again.';
    if (error.credential && error.status === 403) return 'Your session no longer has access. Sign in again.';
    if (error.status === 403) return closing ? 'Only the poll creator or circle owner can close this poll while an active member.' : 'You no longer have access to these polls.';
    if (closing && (error.status === 404 || error.status === 501)) return 'Poll closing is unavailable. Refresh and try again.';
    if (error.status === 404) return 'This poll is unavailable.';
    if (error.status === 409) return 'This poll changed or has closed. Refresh and try again.';
    if (error.status === 400 || error.status === 422) return 'Check the poll details and try again.';
  }
  return 'Could not update polls. Check your connection and try again.';
}
