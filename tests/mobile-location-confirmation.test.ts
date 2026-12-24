import {describe, expect, it} from 'vitest';
import {ShareConfirmation} from '../apps/mobile/features/location/confirmation';

describe('location confirmation lifetime', () => {
  it('rejects a dialog after leaving or backgrounding and permits a fresh dialog', () => {
    const confirmation = new ShareConfirmation();
    const old = confirmation.open(true)!;
    confirmation.cancel();
    const next = confirmation.open(true)!;
    expect(confirmation.accept(old, true)).toBe(false);
    expect(confirmation.accept(next, true)).toBe(true);
    expect(confirmation.accept(next, true)).toBe(false);
  });

  it('prevents duplicate alerts and refuses acceptance while inactive', () => {
    const confirmation = new ShareConfirmation();
    expect(confirmation.open(false)).toBeUndefined();
    const ticket = confirmation.open(true)!;
    expect(confirmation.open(true)).toBeUndefined();
    expect(confirmation.accept(ticket, false)).toBe(false);
    expect(confirmation.open(true)).toBeDefined();
  });

  it('a late dismissal cannot cancel a newer dialog', () => {
    const confirmation = new ShareConfirmation();
    const old = confirmation.open(true)!;
    confirmation.dismiss(old);
    const next = confirmation.open(true)!;
    confirmation.dismiss(old);
    expect(confirmation.accept(next, true)).toBe(true);
  });
});
