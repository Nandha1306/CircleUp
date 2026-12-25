import { describe, expect, it } from 'vitest';
import { inviteShares, inviteTarget } from '../packages/groups-ui/invite-share';

const invalidMessage =
  'Enter an email address, or a phone number with its country code, for example +91 98765 43210.';

describe('inviteTarget', () => {
  it('returns link for blank input', () => {
    expect(inviteTarget('')).toEqual({ channel: 'link' });
    expect(inviteTarget('   ')).toEqual({ channel: 'link' });
  });

  it('returns a trimmed email when input contains @', () => {
    expect(inviteTarget('  Ana@Example.org  ')).toEqual({
      channel: 'email',
      email: 'Ana@Example.org',
    });
  });

  it('strips spaces, hyphens, dots and brackets from phone numbers', () => {
    expect(inviteTarget('+91 98765-43210')).toEqual({
      channel: 'phone',
      phone: '+919876543210',
    });

    expect(inviteTarget('+1 (202).555-0101')).toEqual({
      channel: 'phone',
      phone: '+12025550101',
    });
  });

  it('rejects phone numbers without a country code or invalid text', () => {
    expect(() => inviteTarget('9876543210')).toThrow(invalidMessage);
    expect(() => inviteTarget('abc')).toThrow(invalidMessage);
  });
});

describe('inviteShares', () => {
  const fullLink = 'https://app.example/join#sample-token';

  it('returns an empty list for a link invitation', () => {
    expect(inviteShares({ channel: 'link' }, fullLink, 'Weekend Trip')).toEqual([]);
  });

  it('builds a readable mailto link for email invitations', () => {
    const shares = inviteShares(
      { channel: 'email', email: 'ana@example.org' },
      fullLink,
      'Weekend Trip',
    );

    expect(shares).toHaveLength(1);
    expect(shares[0].label).toBe('Open email app');
    expect(shares[0].url.startsWith('mailto:ana@example.org?')).toBe(true);

    const parsed = new URL(shares[0].url);

    expect(parsed.searchParams.get('subject')).toBe('Join "Weekend Trip" on CircleUp');
    expect(parsed.searchParams.get('body')).toBe(
      `Join my circle "Weekend Trip" on CircleUp: ${fullLink}\nThis invitation lasts 24 hours.`,
    );
  });

  it('builds SMS and WhatsApp links for phone invitations', () => {
    const shares = inviteShares(
      { channel: 'phone', phone: '+919876543210' },
      fullLink,
      'Weekend Trip',
    );

    const expectedMessage =
      `Join my circle "Weekend Trip" on CircleUp: ${fullLink}\nThis invitation lasts 24 hours.`;

    expect(shares.map(share => share.label)).toEqual(['Open SMS app', 'Open WhatsApp']);
    expect(shares[0].url.startsWith('sms:+919876543210?')).toBe(true);
    expect(new URL(shares[0].url).searchParams.get('body')).toBe(expectedMessage);

    expect(shares[1].url.startsWith('https://wa.me/919876543210?')).toBe(true);
    expect(new URL(shares[1].url).searchParams.get('text')).toBe(expectedMessage);
  });

  it('preserves special characters and & in the circle name after decoding', () => {
    const groupName = 'R&D + Friends "A/B" 100%';

    const emailShare = inviteShares(
      { channel: 'email', email: 'ana@example.org' },
      fullLink,
      groupName,
    )[0];

    const phoneShares = inviteShares(
      { channel: 'phone', phone: '+919876543210' },
      fullLink,
      groupName,
    );

    const expectedMessage =
      `Join my circle "${groupName}" on CircleUp: ${fullLink}\nThis invitation lasts 24 hours.`;

    expect(new URL(emailShare.url).searchParams.get('subject')).toBe(
      `Join "${groupName}" on CircleUp`,
    );
    expect(new URL(emailShare.url).searchParams.get('body')).toBe(expectedMessage);
    expect(new URL(phoneShares[1].url).searchParams.get('text')).toBe(expectedMessage);
  });

  it('adds a paste hint when the link does not start with http', () => {
    const pathLink = '/join#sample-token';
    const shares = inviteShares(
      { channel: 'phone', phone: '+919876543210' },
      pathLink,
      'Weekend Trip',
    );

    const expectedMessage =
      `Join my circle "Weekend Trip" on CircleUp: ${pathLink}\n` +
      'This invitation lasts 24 hours. Open CircleUp and paste this into "Invitation link or token".';

    expect(new URL(shares[0].url).searchParams.get('body')).toBe(expectedMessage);
    expect(new URL(shares[1].url).searchParams.get('text')).toBe(expectedMessage);
  });
});
