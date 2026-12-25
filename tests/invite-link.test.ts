import { expect, it } from 'vitest';
import { inviteLink } from '../packages/groups-ui/invite-link';
import { takeInvite } from '../packages/browser/Workspace';

it('builds a complete invitation link from a web origin', () => {
  expect(inviteLink('/join#sample-token', 'https://app.example')).toBe(
    'https://app.example/join#sample-token',
  );
});

it('ignores a trailing slash or path in the web origin', () => {
  expect(inviteLink('/join#sample-token', 'https://app.example/')).toBe(
    'https://app.example/join#sample-token',
  );
  expect(inviteLink('/join#sample-token', 'https://app.example/app/home')).toBe(
    'https://app.example/join#sample-token',
  );
});

it('returns the path unchanged when no web origin is provided', () => {
  expect(inviteLink('/join#sample-token')).toBe('/join#sample-token');
  expect(inviteLink('/join#sample-token', '')).toBe('/join#sample-token');
});

it('leaves an already absolute link unchanged', () => {
  expect(inviteLink('https://other.example/join#sample-token', 'https://app.example')).toBe(
    'https://other.example/join#sample-token',
  );
});

it('lets takeInvite read the token back from the complete link', () => {
  const full = inviteLink('/join#sample-token', 'https://app.example');

  expect(takeInvite(new URL(full), () => {})).toBe('sample-token');
});
