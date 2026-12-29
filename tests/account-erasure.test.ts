import { isValidElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { erasurePass, startErasure } from '../packages/member-auth/erasure.js';
import { createDeletionApi, DeleteAccount, type DeletionApi } from '../packages/member-ui/deletion.js';

/**
 * The repository has no DOM test renderer, so these three hooks are replaced with a tiny runtime:
 * the component is called as a function and its element tree is read directly.
 */
const hooks = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  effects: [] as (() => void | (() => void))[],
}));

vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();

  const slot = <T>(initial: () => T): [T, number] => {
    const index = hooks.cursor++;
    if (!(index in hooks.slots)) hooks.slots[index] = initial();

    return [hooks.slots[index] as T, index];
  };

  const mocked = {
    ...actual,
    useState: <T>(initial: T) => {
      const [value, index] = slot(() => initial);

      return [value, (next: T) => (hooks.slots[index] = next)];
    },
    useRef: <T>(initial: T) => slot(() => ({ current: initial }))[0],
    useEffect: (effect: () => void | (() => void)) => {
      // Every effect in this component runs once for the life of one session.
      slot(() => hooks.effects.push(effect));
    },
  };

  return { ...mocked, default: mocked };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const ana = 'aaaaaaaa-0000-4000-8000-000000000001';
const ben = 'bbbbbbbb-0000-4000-8000-000000000002';

/** Let every already-resolved promise run. */
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => (resolve = done));

  return { promise, resolve };
}

describe('erasure pass', () => {
  const due = [
    { userId: ana, email: 'ana@example.test' },
    { userId: ben, email: '' },
  ];

  it('confirms only after the erasure succeeded', async () => {
    const order: string[] = [];

    await erasurePass(
      {
        list: async () => [due[0]],
        confirm: async () => void order.push('confirm'),
      },
      'groups',
      async () => {
        await settle();
        order.push('erased');
      },
    );

    expect(order).toEqual(['erased', 'confirm']);
  });

  it('keeps going after a failure and never logs ids or emails', async () => {
    const confirm = vi.fn(async () => {});
    const warn = vi.fn();

    await erasurePass(
      { list: async () => due, confirm },
      'groups',
      async member => {
        if (member.userId === ana) throw new Error(`cannot erase ${ana} ana@example.test`);
      },
      warn,
    );

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith('groups', ben);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/aaaaaaaa|ana@/);
  });

  it('survives Identity being unavailable', async () => {
    const erase = vi.fn();

    await expect(
      erasurePass(
        { list: async () => Promise.reject(new Error('down')), confirm: vi.fn() },
        'events',
        erase,
        () => {},
      ),
    ).resolves.toBeUndefined();

    expect(erase).not.toHaveBeenCalled();
  });

  it('starts nothing outside real member mode', async () => {
    vi.stubEnv('MEMBER_JWT_PUBLIC_KEY_FILE', '');
    const interval = vi.spyOn(globalThis, 'setInterval');
    const app = Fastify();

    startErasure(app, 'events', async () => {});
    await app.ready();

    expect(interval).not.toHaveBeenCalled();
    await app.close();
  });
});

describe('Delete my account control', () => {
  interface Control {
    label: string;
    disabled: boolean;
    press(): void;
    change(value: string): void;
    text: string;
  }

  /** Mount the component over fake controls and give back ways to read and press them. */
  function mount(api: Partial<DeletionApi>, ownedCircles = async (): Promise<string[]> => []) {
    hooks.slots = [];
    hooks.effects = [];

    const signedOut = vi.fn();
    const Line = () => null;
    const Button = () => null;
    const Field = () => null;
    const props = {
      Line,
      Button,
      Field,
      signedOut,
      ownedCircles,
      api: {
        status: async () => ({ scheduled: false as const }),
        requestCode: async () => {},
        schedule: async () => ({ scheduled: true as const, eraseAt: '2027-01-01T00:00:00Z' }),
        cancel: async () => {},
        ...api,
      },
    };

    let cleanups: (void | (() => void))[] = [];

    /** Call the component again and list what it drew. */
    function render(): Control[] {
      hooks.cursor = 0;
      const tree = DeleteAccount(props) as { props: { children?: ReactNode } };

      return [tree.props.children]
        .flat(2)
        .filter(isValidElement)
        .map(element => element.props as Control);
    }

    render();
    cleanups = hooks.effects.map(effect => effect());

    return {
      signedOut,
      text: () => render().map(item => item.text ?? item.label).join(' | '),
      find: (label: string) => render().find(item => item.label === label)!,
      unmount: () => cleanups.forEach(cleanup => cleanup?.()),
    };
  }

  it('stops an owner and names the circles', async () => {
    const view = mount({}, async () => ['Hikers', 'Book club']);
    await settle();

    view.find('Delete my account').press();
    await settle();

    expect(view.text()).toContain('Hikers, Book club');
    expect(view.text()).toContain('Hand over these circles first, then try again.');
    expect(view.text()).not.toContain('Send code to my email');
  });

  it('needs six digits, then signs out with an explanation', async () => {
    const schedule = vi.fn(async () => ({
      scheduled: true as const,
      eraseAt: '2027-01-01T00:00:00Z',
    }));
    const view = mount({ schedule });
    await settle();

    view.find('Delete my account').press();
    await settle();
    view.find('Deletion code').change('12345');

    expect(view.find('Delete my account in 7 days').disabled).toBe(true);
    view.find('Deletion code').change('123456');
    expect(view.find('Delete my account in 7 days').disabled).toBe(true);
    view.find('I understand').press();
    expect(view.find('Delete my account in 7 days').disabled).toBe(false);

    view.find('Delete my account in 7 days').press();
    await settle();

    expect(schedule).toHaveBeenCalledWith('123456', expect.any(AbortSignal));
    expect(view.signedOut).toHaveBeenCalledWith(expect.stringContaining('signed out because'));
  });

  it('ignores answers that arrive after unmount', async () => {
    const answer = deferred<{ scheduled: true; eraseAt: string }>();
    const view = mount({ schedule: () => answer.promise });
    await settle();

    view.find('Delete my account').press();
    await settle();
    view.find('Deletion code').change('123456');
    view.find('I understand').press();
    view.find('Delete my account in 7 days').press();
    view.unmount();

    answer.resolve({ scheduled: true, eraseAt: '2027-01-01T00:00:00Z' });
    await settle();

    expect(view.signedOut).not.toHaveBeenCalled();
  });

  it('shows the date and keeps the account on request', async () => {
    const cancel = vi.fn(async () => {});
    const view = mount({
      status: async () => ({ scheduled: true, eraseAt: '2027-01-01T12:00:00Z' }),
      cancel,
    });
    await settle();

    expect(view.text()).toContain('Your account will be deleted on');
    view.find('Keep my account').press();
    await settle();

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(view.text()).toContain('Your account will be kept.');
  });
});

describe('deletion client transport', () => {
  it('uses cookies on web and a bearer credential on mobile', async () => {
    for (const platform of ['web', 'mobile'] as const) {
      const send = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
        Response.json({ scheduled: false }),
      );

      await createDeletionApi({
        origin: 'https://identity.example',
        platform,
        email: 'ana@example.test',
        access: async () => 'access-secret',
        fetch: send as unknown as typeof fetch,
      }).status();

      const [url, init] = send.mock.calls[0];
      expect(url).toBe('https://identity.example/v1/auth/deletion');
      expect(init.credentials).toBe(platform === 'web' ? 'include' : 'omit');
      expect((init.headers as Record<string, string>).Authorization).toBe(
        platform === 'web' ? undefined : 'Bearer access-secret',
      );
    }
  });
});
