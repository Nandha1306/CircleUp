import { describe, expect, it, vi } from 'vitest';
import { circleJoinToken, invitationFromUrl, invitationHost } from '../apps/mobile/features/links/invite-links';
import configure from '../apps/mobile/app.config';

describe('phone invitation URL boundary', () => {
  const token = 'a'.repeat(64);
  it('adds an autoVerify exact-path Android filter while preserving existing native configuration', () => {
    vi.stubEnv('EXPO_PUBLIC_CIRCLEUP_INVITE_HOST', 'circleup.example');
    vi.stubEnv('CIRCLEUP_FIREBASE_ANDROID_CONFIG', 'synthetic-google-services.json');
    try {
      const config = configure({ config: { name: 'CircleUp', slug: 'circleup', scheme: 'circleup',
        android: { package: 'com.anonymous.circleup', intentFilters: [{ action: 'VIEW', data: [{ scheme: 'circleup' }] }] } },
      } as Parameters<typeof configure>[0]);
      expect(config.scheme).toBe('circleup');
      expect(config.android?.package).toBe('com.anonymous.circleup');
      expect(config.android?.googleServicesFile).toBe('synthetic-google-services.json');
      expect(config.android?.intentFilters).toHaveLength(2);
      expect(config.android?.intentFilters?.[1]).toMatchObject({ autoVerify: true,
        data: [{ scheme: 'https', host: 'circleup.example', path: '/join' }] });
    } finally { vi.unstubAllEnvs(); }
  });
  it('rejects invalid build host settings rather than registering broad Android routing', () => {
    vi.stubEnv('EXPO_PUBLIC_CIRCLEUP_INVITE_HOST', '*.example.test');
    try { expect(() => configure({ config: { name: 'CircleUp', slug: 'circleup' } } as Parameters<typeof configure>[0])).toThrow('Use a DNS host'); }
    finally { vi.unstubAllEnvs(); }
  });
  it('accepts exact configured HTTPS invitations and shared-circle links', () => {
    expect(invitationFromUrl('https://circleup.example/join#' + token, 'circleup.example')).toBe(token);
    expect(invitationFromUrl('https://circleup.example/join#g_' + token, 'circleup.example')).toBe('g_' + token);
    expect(invitationFromUrl('https://CIRCLEUP.EXAMPLE/join#' + token, 'CircleUp.Example')).toBe(token);
  });
  it.each([
    'https://evil.example/join#', 'http://circleup.example/join#',
    'https://circleup.example.evil.test/join#', 'https://user@circleup.example/join#',
    'https://circleup.example:443/join#', 'https://circleup.example/join/extra#',
    'https://circleup.example/join/#', 'https://circleup.example/other/../join#',
    'https://circleup.example/%6aoin#', 'https://circleup.example/join?next=evil#',
    'https://circleup.example/join?#', ' https://circleup.example/join#',
  ])('rejects unsafe HTTPS routing: %s', prefix => {
    expect(invitationFromUrl(prefix + token, 'circleup.example')).toBeUndefined();
  });
  it('rejects missing/invalid host configuration and malformed HTTPS tokens', () => {
    for (const host of ['', '*.example.test', 'https://circleup.example', 'circleup.example:443', 'circleup.example/path', '127.0.0.1', 'circleup.example.', ' circleup.example']) {
      expect(invitationHost(host)).toBeUndefined();
      expect(invitationFromUrl('https://circleup.example/join#' + token, host)).toBeUndefined();
    }
    for (const fragment of ['short', 'x'.repeat(64), 'A'.repeat(64), token + '%2F', token + '\n']) {
      expect(invitationFromUrl('https://circleup.example/join#' + fragment, 'circleup.example')).toBeUndefined();
    }
  });
  it('extracts only the custom-scheme join fragment', () => {
    expect(invitationFromUrl('circleup://join#' + token)).toBe(token);
    expect(invitationFromUrl('circleup://join#g_' + token)).toBe('g_' + token);
    expect(invitationFromUrl('circleup://join/#' + token)).toBe(token);
  });
  it('recognizes a circle link and removes only its routing prefix', () => {
    expect(circleJoinToken('g_' + token)).toBe(token);
    expect(circleJoinToken(token)).toBeUndefined();
    expect(circleJoinToken('g_short')).toBeUndefined();
    expect(circleJoinToken('g_' + 'A'.repeat(64))).toBeUndefined();
  });
  it.each([
    'https://example.test/join#', 'circleup://other#', 'circleup://join/path#',
    'circleup://join?redirect=evil#', 'circleup://user@join#', 'circleup://join:123#',
  ])('refuses unexpected routing: %s', prefix => {
    expect(invitationFromUrl(prefix + token)).toBeUndefined();
  });
  it('refuses malformed and oversized fragments', () => {
    for (const input of ['circleup://join#short', 'circleup://join#' + 'x'.repeat(513),
      'circleup://join#' + token + '%2F', 'not a URL']) {
      expect(invitationFromUrl(input)).toBeUndefined();
    }
  });
});
