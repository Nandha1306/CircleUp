import { describe, expect, it, vi } from 'vitest';

// A minimal stand-in for React: state lives in slots and each render() reads them again.
const slots = vi.hoisted(() => ({ values: [] as unknown[], at: 0 }));

vi.mock('react', () => {
  const slot = <T>(initial: T) => {
    const index = slots.at++;
    if (!(index in slots.values)) slots.values[index] = initial;

    return index;
  };

  return {
    useState: <T>(initial: T) => {
      const index = slot(initial);

      return [slots.values[index], (value: T) => (slots.values[index] = value)];
    },
    useRef: <T>(initial: T) => slots.values[slot({ current: initial })],
    useCallback: <T>(work: T) => work,
    useEffect: () => {},
  };
});

const { useReport } = await import('../packages/media-client/useReport.js');
const { MediaClientError } = await import('../packages/media-client');

const photo = '00000000-0000-4000-8000-000000000004';

describe('Photo report box', () => {
  it('reuses the key after a failure, so one report is saved', async () => {
    const report = vi
      .fn()
      .mockRejectedValueOnce(new MediaClientError(0, 'REQUEST_FAILED', 'Check your connection.'))
      .mockResolvedValue(undefined);

    const render = () => {
      slots.at = 0;

      return useReport({ report } as never, 'group');
    };

    render().open(photo);
    render().setReason('Not mine');
    await render().send();
    expect(render()).toMatchObject({ photoId: photo, message: 'Check your connection.' });

    // Closing and typing the same words again is still the same report.
    render().close();
    render().open(photo);
    render().setReason('Not mine');
    const send = render().send;
    await Promise.all([send(), send()]);

    expect(report).toHaveBeenCalledTimes(2);
    expect(report.mock.calls[1][2]).toBe(report.mock.calls[0][2]);
    expect(render().photoId).toBeUndefined();
    expect(render().message).toContain('Report sent');
  });
});
