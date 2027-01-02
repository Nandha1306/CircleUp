import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// A minimal stand-in for React: state lives in slots and each render reads them again.
const hooks = vi.hoisted(() => ({
  values: [] as unknown[],
  at: 0,
  effects: [] as (() => void)[],
}));

vi.mock('react', async original => ({
  ...(await original<typeof import('react')>()),
  useState: <T>(initial: T) => {
    const index = hooks.at++;
    if (!(index in hooks.values)) hooks.values[index] = initial;

    return [hooks.values[index], (value: T) => (hooks.values[index] = value)];
  },
  // Like React: run after the first render, then only when the dependency list changes.
  useEffect: (effect: () => void, dependencies?: unknown[]) => {
    const index = hooks.at++;
    const before = hooks.values[index] as unknown[] | undefined;
    hooks.values[index] = dependencies;

    const same = before && dependencies?.length === before.length &&
      dependencies.every((value, at) => Object.is(value, before[at]));
    if (!same) hooks.effects.push(effect);
  },
}));

const { Dashboard } = await import('../apps/admin/features/dashboard/Dashboard');
const { setSession, clearSession } = await import('../packages/browser/api');

type Props = { children?: ReactNode; onClick?: () => void; disabled?: boolean };
type Card = { text: string; button: string; press: () => void };

const good: Record<string, object> = {
  accounts: { scope: 'global', totals: { active: { count: 120 }, suspended: { count: 0 } } },
  groups: {
    scope: 'regions',
    totals: { forming: { count: 8 }, active: { count: 31 }, disabled: { fewerThan: 5 } },
  },
  reports: { scope: 'global', totals: { open: { count: 3 } } },
  calls: { scope: 'global', totals: { startedToday: { count: 14 }, activeNow: { count: 1 } } },
};

let answers: Record<string, () => Response | Promise<Response>>;
let requests: string[];

/** Find the one button inside a rendered card. */
function findButton(node: ReactNode): ReactElement<Props> | undefined {
  if (Array.isArray(node)) return node.map(findButton).find(Boolean);
  if (!isValidElement<Props>(node)) return undefined;

  return node.type === 'button' ? node : findButton(node.props.children);
}

/** Render every card once and return what an admin can read and press. */
function render(): Card[] {
  hooks.at = 0;
  // Totals stay grouped in the overview grid; latest queues are a separate region.
  const dashboard = Dashboard().props.children as ReactElement<{ children: ReactNode }> [];
  const cards = dashboard[0].props.children as ReactElement<object, (props: object) => ReactElement>[];

  const shown = cards.map(card => {
    const element = card.type(card.props);
    const button = findButton(element)!;

    return {
      text: renderToStaticMarkup(element).replaceAll(/<[^>]+>/g, ' ').replaceAll(/\s+/g, ' '),
      button: renderToStaticMarkup(button).replaceAll(/<[^>]+>/g, ''),
      press: button.props.onClick!,
    };
  });

  hooks.effects.splice(0).forEach(effect => effect());

  return shown;
}

/** Let the pending requests finish. */
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

beforeEach(() => {
  Object.assign(hooks, { values: [], at: 0, effects: [] });
  requests = [];
  answers = Object.fromEntries(
    Object.entries(good).map(([name, body]) => [name, () => Response.json(body)]),
  );
  vi.stubGlobal('fetch', async (path: string) => {
    requests.push(path);

    return answers[path.split('/').at(-1)!]();
  });
  setSession({ accessToken: 'admin-token', tokenType: 'Bearer', expiresIn: 300 });
});

afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});

it('loads all four cards by itself and shows when', async () => {
  expect(render().every(card => card.text.includes('Loading…'))).toBe(true);
  await settle();

  const [accounts, circles, reports, calls] = render();
  expect(requests).toEqual([
    '/v1/admin/totals/accounts',
    '/v1/admin/totals/groups',
    '/v1/admin/totals/reports',
    '/v1/admin/totals/calls',
  ]);
  // More renders must not ask again, or the page would reload without end.
  render();
  await settle();
  expect(requests).toHaveLength(4);

  expect(accounts.text).toContain('Active 120 Suspended 0 All regions.');
  expect(circles.text).toContain('Forming 8 Active 31 Disabled Fewer than 5 Your regions only.');
  expect(reports.text).toContain('Open 3');
  expect(calls.text).toContain('Started today 14 Active now 1 Today starts at 00:00 UTC.');

  for (const card of [accounts, circles, reports, calls]) {
    expect(card.text).toContain('Loaded at ');
    expect(card.button).toBe('Refresh');
  }
});

it('keeps a stopped service inside its own card until Try again works', async () => {
  answers.calls = () => new Response(null, { status: 503 });
  answers.groups = () => Promise.reject(new TypeError('network'));
  render();
  await settle();

  const [accounts, circles, , calls] = render();
  expect(accounts.text).toContain('Active 120');
  expect(circles.text).toContain('Cannot reach the service.');
  expect(calls.text).toContain('This service is not available right now.');
  expect(calls.text).not.toContain('Active now');
  expect(calls.button).toBe('Try again');

  answers.calls = () => Response.json(good.calls);
  calls.press();
  await settle();

  expect(render()[3].text).toContain('Active now 1');
  // Only the pressed card asked again.
  expect(requests).toHaveLength(5);
});

it('shows a missing permission only in its card', async () => {
  answers.reports = () => new Response(null, { status: 403 });
  render();
  await settle();

  const [accounts, , reports] = render();
  expect(reports.text).toContain('You do not have permission to see these numbers.');
  expect(reports.button).toBe('Try again');
  expect(accounts.text).toContain('Active 120');
});

it('removes old numbers when a refresh is refused', async () => {
  render();
  await settle();

  answers.accounts = () => new Response(null, { status: 403 });
  render()[0].press();
  await settle();

  expect(render()[0].text).not.toContain('120');
});

it('never shows an unexpected answer as a number', async () => {
  answers.reports = () => Response.json({ scope: 'global', totals: {} });
  render();
  await settle();

  expect(render()[2].text).toContain('The service sent an unexpected answer.');
});
