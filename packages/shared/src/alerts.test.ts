import { describe, expect, it } from 'vitest';
import { ALERT_KINDS, defaultAlertSettings, isEmailAddress } from './alerts.ts';

describe('isEmailAddress', () => {
  it.each(['you@example.com', 'first.last+lookout@mail.example.co.uk'])('accepts %s', (value) => {
    expect(isEmailAddress(value)).toBe(true);
  });

  it.each([
    '',
    'you',
    'you@localhost',
    'you@example.com, them@example.com',
    'You <you@example.com>',
    'you@example.com\r\nBcc: them@example.com',
    `${'a'.repeat(250)}@example.com`,
  ])('refuses %j', (value) => {
    expect(isEmailAddress(value)).toBe(false);
  });
});

describe('defaultAlertSettings', () => {
  it('has no address, so sends nothing, and leaves the noisy kinds off', () => {
    const { email, kinds } = defaultAlertSettings();
    expect(email).toBe('');
    expect(Object.keys(kinds)).toEqual([...ALERT_KINDS]);
    expect(ALERT_KINDS.filter((kind) => !kinds[kind])).toEqual(['cpu', 'recovery']);
  });
});
