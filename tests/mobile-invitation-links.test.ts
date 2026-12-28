import { describe, expect, it } from 'vitest';
import { invitationFromUrl } from '../apps/mobile/features/links/invite-links';

describe('phone invitation URL boundary', () => {
  const token = 'synthetic_invitation_token_123456789';
  it('extracts only the custom-scheme join fragment', () => {
    expect(invitationFromUrl('circleup://join#' + token)).toBe(token);
    expect(invitationFromUrl('circleup://join/#' + token)).toBe(token);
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
