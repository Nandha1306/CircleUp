import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { listEligibleGroupMembers } from '../services/notifications/src/arrival.js';

const rpcState = vi.hoisted(() => ({
  invoke: vi.fn(),
  close: vi.fn(),
}));

vi.mock('@grpc/grpc-js', () => ({
  Client: class {
    makeUnaryRequest(...args: unknown[]) {
      return rpcState.invoke(...args);
    }

    close() {
      rpcState.close();
    }
  },
  credentials: { createSsl: vi.fn(() => ({})) },
  status: { DEADLINE_EXCEEDED: 4, UNAVAILABLE: 14 },
}));

vi.mock('@grpc/proto-loader', () => ({
  loadSync: () => ({
    'circleup.internal.v1.MembershipService': {
      ListEligibleGroupMembers: {
        path: '/circleup.internal.v1.MembershipService/ListEligibleGroupMembers',
        requestSerialize: vi.fn(),
        responseDeserialize: vi.fn(),
      },
    },
  }),
}));

vi.mock('node:fs', () => ({
  readFileSync: vi.fn(() => Buffer.from('test certificate material')),
}));

vi.mock('../packages/events/contract.js', () => ({
  locationArrivalEvent: vi.fn(),
}));

type EligibleRequest = { groupId: string; pageSize: number; pageToken: string };
type RpcCallback = (error: (Error & { code: number }) | null, value?: unknown) => void;
type RpcArgs = [string, unknown, unknown, EligibleRequest, { deadline: Date }, RpcCallback];

const groupId = '00000000-0000-4000-8000-000000000123';
const memberA = '00000000-0000-4000-8000-000000000124';
const memberB = '00000000-0000-4000-8000-000000000125';

function setRpcImplementation(implementation: (args: RpcArgs) => unknown): void {
  rpcState.invoke.mockImplementation((...args: unknown[]) =>
    implementation(args as RpcArgs),
  );
}

function grpcError(code: number): Error & { code: number } {
  return Object.assign(new Error(`gRPC status ${code}`), { code });
}

beforeEach(() => {
  rpcState.invoke.mockReset();
  rpcState.close.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

it('retries only retryable errors, with the same token and bounded backoff', async () => {
  vi.useFakeTimers();
  const requestTokens: string[] = [];
  const requestTimes: number[] = [];
  let attempt = 0;

  setRpcImplementation(args => {
    const [, , , request, , callback] = args;
    requestTokens.push(request.pageToken);
    requestTimes.push(Date.now());
    attempt++;
    if (attempt === 1) callback(grpcError(14));
    else if (attempt === 2) callback(grpcError(4));
    else callback(null, { userIds: [memberA], nextPageToken: '' });
  });

  const pending = listEligibleGroupMembers(groupId);
  await vi.runAllTimersAsync();

  await expect(pending).resolves.toEqual([memberA]);
  expect(requestTokens).toEqual(['', '', '']);
  expect(requestTimes).toEqual([requestTimes[0], requestTimes[0] + 50, requestTimes[0] + 150]);
  expect(rpcState.invoke).toHaveBeenCalledTimes(3);
  expect(rpcState.close).toHaveBeenCalledOnce();
});

it('does not retry terminal authorization, argument, not-found, or other errors', async () => {
  for (const code of [7, 3, 5, 13]) {
    rpcState.invoke.mockReset();
    setRpcImplementation(args => {
      const [, , , , , callback] = args;
      callback(grpcError(code));
    });

    await expect(listEligibleGroupMembers(groupId)).rejects.toMatchObject({ code });
    expect(rpcState.invoke).toHaveBeenCalledOnce();
  }
});

it('throws after three attempts on a later page instead of returning collected members', async () => {
  vi.useFakeTimers();
  let calls = 0;
  const tokens: string[] = [];

  setRpcImplementation(args => {
    const [, , , request, , callback] = args;
    calls++;
    tokens.push(request.pageToken);
    if (calls === 1) callback(null, { userIds: [memberA], nextPageToken: 'cursor-a' });
    else callback(grpcError(14));
  });

  const pending = listEligibleGroupMembers(groupId);
  const assertion = expect(pending).rejects.toMatchObject({ code: 14 });
  await vi.runAllTimersAsync();

  await assertion;
  expect(calls).toBe(4);
  expect(tokens).toEqual(['', 'cursor-a', 'cursor-a', 'cursor-a']);
  expect(rpcState.close).toHaveBeenCalledOnce();
});

it('bounds the full page walk to 15 seconds and each RPC to at most 1200ms', async () => {
  vi.useFakeTimers();
  const deadlineBudgets: number[] = [];
  let calls = 0;

  setRpcImplementation(args => {
    const [, , , , options, callback] = args;
    calls++;
    deadlineBudgets.push(options.deadline.getTime() - Date.now());
    setTimeout(
      () => callback(null, { userIds: [memberA], nextPageToken: `cursor-${calls}` }),
      1100,
    );
    return { cancel: vi.fn() };
  });

  const pending = listEligibleGroupMembers(groupId);
  const assertion = expect(pending).rejects.toThrow('15000ms total deadline');
  await vi.advanceTimersByTimeAsync(16000);
  await assertion;

  expect(calls).toBeGreaterThan(1);
  expect(calls).toBeLessThan(20);
  expect(deadlineBudgets[0]).toBe(1200);
  expect(deadlineBudgets.every(budget => budget > 0 && budget <= 1200)).toBe(true);
  expect(deadlineBudgets.some(budget => budget < 1200)).toBe(true);
  expect(rpcState.close).toHaveBeenCalledOnce();
});

it('validates pages, follows cursors, and deduplicates members across pages', async () => {
  const requests: EligibleRequest[] = [];
  const pages = [
    { userIds: [memberA, memberB], nextPageToken: 'cursor-a' },
    { userIds: [memberB], nextPageToken: 'cursor-b' },
    { userIds: [memberA], nextPageToken: '' },
  ];

  setRpcImplementation(args => {
    const [, , , request, , callback] = args;
    requests.push(request);
    callback(null, pages[requests.length - 1]);
  });

  await expect(listEligibleGroupMembers(groupId)).resolves.toEqual([memberA, memberB]);
  expect(requests).toEqual([
    { groupId, pageSize: 200, pageToken: '', causedBy: '' },
    { groupId, pageSize: 200, pageToken: 'cursor-a', causedBy: '' },
    { groupId, pageSize: 200, pageToken: 'cursor-b', causedBy: '' },
  ]);

  rpcState.invoke.mockReset();
  setRpcImplementation(args => {
    const [, , , , , callback] = args;
    callback(null, { userIds: [memberA], nextPageToken: undefined });
  });
  await expect(listEligibleGroupMembers(groupId)).rejects.toThrow('invalid member-list page');
});

it('rejects a cursor cycle before requesting a page twice', async () => {
  let calls = 0;
  setRpcImplementation(args => {
    const [, , , request, , callback] = args;
    calls++;
    callback(null, {
      userIds: [memberA],
      nextPageToken:
        request.pageToken === ''
          ? 'cursor-a'
          : request.pageToken === 'cursor-a'
            ? 'cursor-b'
            : 'cursor-a',
    });
  });

  await expect(listEligibleGroupMembers(groupId)).rejects.toThrow('repeated a member-list page token');
  expect(calls).toBe(3);
});
