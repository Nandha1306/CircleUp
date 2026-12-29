import { describe, expect, it } from 'vitest';
import { circleJoinToken, invitationFromUrl } from '../apps/mobile/features/links/invite-links';

describe('phone invitation URL boundary', () => {
  const token = 'a'.repeat(64);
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
