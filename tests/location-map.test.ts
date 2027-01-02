import { it, expect, describe } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { markersFor, places, inside, type Snapshot } from '../packages/location-ui/model';
import { mapsLink } from '../packages/location-ui/geographic';
import { Location } from '../packages/location-ui/Location';
import { MapVisibility } from '../packages/location-ui/MapVisibility';
import type { MemberSessionAccess } from '../packages/member-ui/session';
it('clears revoked points without dropping independent pins', () => {
  const endsAt = new Date(5000).toISOString();
  const shares = [{ id: 'a', userId: '1', endsAt, latestPoint: places[0] }];
  const pins = [
    {
      id: 'b',
      userId: '2',
      expiresAt: new Date(8000).toISOString(),
      position: places[2],
    },
  ];
  expect(markersFor({ shares, pins }, 0).filter(inside)).toHaveLength(2);
  expect(markersFor({ shares: [], pins }, 1).map((m) => m.key)).toEqual(['b']);
  expect(markersFor({ shares, pins }, 5000).map((m) => m.key)).toEqual(['b']);
  expect(markersFor({ shares, pins }, 8000)).toEqual([]);
  // The point deadline is independent of the still-active share and a pin's lifetime.
  const expiringPoint = [{ ...shares[0], latestPointExpiresAt: new Date(1000).toISOString() }];
  expect(markersFor({ shares: expiringPoint, pins }, 999)).toHaveLength(2);
  expect(markersFor({ shares: expiringPoint, pins }, 1000).map(marker => marker.key)).toEqual(['b']);
  expect(
    markersFor(
      { shares: [{ ...shares[0], latestPoint: undefined }], pins: [] },
      1,
    ),
  ).toEqual([]);
});

describe('a maps link', () => {
  it('keeps the exact coordinates, negative ones too', () => {
    expect(mapsLink({ latitude: 12.5, longitude: 77.25 }))
      .toBe('https://www.google.com/maps/search/?api=1&query=12.5,77.25');
    expect(mapsLink({ latitude: -33.5, longitude: -70.25 }))
      .toBe('https://www.google.com/maps/search/?api=1&query=-33.5,-70.25');
  });

  it('is not made for a position outside the real range', () => {
    expect(mapsLink({ latitude: 91, longitude: 0 })).toBeUndefined();
    expect(mapsLink({ latitude: 0, longitude: 181 })).toBeUndefined();
  });
});

describe('shared places for a signed-in app without a location bridge', () => {
  const later = new Date(Date.now() + 60_000).toISOString();
  const earlier = new Date(Date.now() - 60_000).toISOString();
  const point = { latitude: 12.5, longitude: 77.25 };
  const share = { id: 's', userId: 'asha', endsAt: later, latestPoint: point, latestPointExpiresAt: later };
  const pin = { id: 'p', userId: 'asha', expiresAt: later, position: { ...point, label: 'Library' } };

  /** Render with plain web controls, keeping each button so it can be pressed. */
  function render(liveSnapshot?: Snapshot, signedIn = true, shown = true) {
    const buttons: { label: string; press(): void }[] = [];
    const opened: string[] = [];

    const html = renderToStaticMarkup(createElement(MapVisibility.Provider, { value: shown }, createElement(Location, {
      account: 1,
      id: 'circle',
      members: [{ userId: 'asha', role: 'member', displayName: 'Asha' }],
      MapView: () => null,
      Line: ({ text }: { text: string }) => createElement('p', null, text),
      Button: (button: { label: string; press(): void }) => {
        buttons.push(button);

        return createElement('button', null, button.label);
      },
      session: signedIn ? {} as MemberSessionAccess : undefined,
      liveMode: signedIn,
      liveSnapshot,
      openUrl: (url: string) => { opened.push(url); },
    })));

    return { html, buttons, opened };
  }

  it('lists people and pins, and opens a position only when asked', () => {
    const view = render({ shares: [share], pins: [pin] });

    expect(view.html).toContain('<p>Asha</p>');
    expect(view.html).toContain('<p>Pin · Library</p>');
    expect(view.html).not.toMatch(/demo|Post group pin|Send selected point/i);
    expect(view.buttons.map(button => button.label)).toEqual(['Open Asha in Maps', 'Open Library in Maps']);
    expect(view.opened).toEqual([]);

    view.buttons[0]!.press();
    expect(view.opened).toEqual(['https://www.google.com/maps/search/?api=1&query=12.5,77.25']);
  });

  it('leaves out an ended share, an old point and an expired pin', () => {
    const view = render({
      shares: [{ ...share, endsAt: earlier }, { ...share, id: 'old', latestPointExpiresAt: earlier }],
      pins: [{ ...pin, expiresAt: earlier }],
    });

    expect(view.html).toContain('Nobody is sharing a location right now.');
    expect(view.buttons).toEqual([]);
  });

  it('shows no rows once the live snapshot is gone', () => {
    const view = render(undefined);

    expect(view.html).toContain('Loading shared places…');
    expect(view.html).not.toContain('Asha');
    expect(view.buttons).toEqual([]);
  });

  it('hides authorized places and actions while the map tab is hidden', () => {
    const view = render({ shares: [share], pins: [pin] }, true, false);
    expect(view.html).not.toContain('<p>Asha</p>');
    expect(view.html).not.toContain('Pin · Library');
    expect(view.buttons).toEqual([]);
  });

  it('leaves the demo for an app without a session', () => {
    const view = render(undefined, false);

    expect(view.html).toContain('Group map · Simulated locations');
    expect(view.html).not.toContain('Shared places');
  });
});
