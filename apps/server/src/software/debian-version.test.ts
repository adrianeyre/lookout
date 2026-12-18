import { describe, expect, it } from 'vitest';
import { compareDebianVersions, plainVersion } from './debian-version.ts';

describe('compareDebianVersions', () => {
  // Each pair is a < b, as `dpkg --compare-versions a lt b` says.
  it.each([
    ['1:2.53.0-1ubuntu1.2', '1:2.53.0-1ubuntu1.3'],
    ['2.53.0-1', '1:1.0-1'],
    ['1.0~rc1-1', '1.0-1'],
    ['1.0-1', '1.0-1ubuntu1'],
    ['1.0-1ubuntu1', '1.0-2'],
    ['1.9', '1.10'],
    ['1.0', '1.0-1'],
    ['1.0', '1.0.1'],
    ['1.0+b1', '1.0.1'],
    ['10.2p1-2ubuntu3.8', '10.2p1-2ubuntu3.9'],
    ['1.0a', '1.0b'],
    ['1.0~', '1.0'],
    ['1.0', '1.0+'],
  ])('%s is older than %s', (a, b) => {
    expect(compareDebianVersions(a, b)).toBeLessThan(0);
    expect(compareDebianVersions(b, a)).toBeGreaterThan(0);
  });

  it('treats leading zeros and a zero epoch as the same', () => {
    expect(compareDebianVersions('0:1.01-1', '1.1-1')).toBe(0);
  });
});

describe('plainVersion', () => {
  it.each([
    ['1:2.53.0-1ubuntu1', '2.53.0'],
    ['1:10.2p1-2ubuntu3.8', '10.2p1'],
    ['3.14.3-0ubuntu2', '3.14.3'],
    ['2.76.3+ubuntu26.04', '2.76.3'],
    ['0.36.2-9build1', '0.36.2'],
    ['2.103.3', '2.103.3'],
    ['1.2.3+dfsg-4', '1.2.3'],
  ])('%s is %s', (full, plain) => {
    expect(plainVersion(full)).toBe(plain);
  });
});
