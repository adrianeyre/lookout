import { describe, expect, it } from 'vitest';
import {
  MAX_MESSAGE_BYTES,
  MESSAGE_CALL,
  MESSAGE_REPLY,
  decodeMessage,
  encodeMessage,
  splitSignature,
} from './wire.ts';

describe('D-Bus wire format', () => {
  it('splits a signature into complete types', () => {
    expect(splitSignature('sa{sv}(ou)aas')).toEqual(['s', 'a{sv}', '(ou)', 'aas']);
    for (const broken of ['a', '(s', '(s(u)', 'a{s']) {
      expect(() => splitSignature(broken), broken).toThrow(/ends early/);
    }
    expect(() => splitSignature('a'.repeat(100) + 's')).toThrow(/too deeply/);
  });

  it('writes a Hello call exactly as the specification lays it out', () => {
    const hello = encodeMessage({
      type: MESSAGE_CALL,
      serial: 1,
      path: '/org/freedesktop/DBus',
      interface: 'org.freedesktop.DBus',
      member: 'Hello',
      destination: 'org.freedesktop.DBus',
      body: [],
    });
    // Little-endian, call, no flags, version 1, empty body, serial 1, 109 bytes of fields.
    expect(hello.subarray(0, 16).toString('hex')).toBe('6c01000100000000010000006d000000');
    expect(hello.subarray(16, 24).toString('hex')).toBe('01016f0015000000');
    expect(hello.length).toBe(128);
  });

  it('reads back every type it writes, with their alignment', () => {
    const body = [
      'grüße',
      ['a', 'bc'],
      [
        ['Text', { signature: 's', value: 'x' }],
        ['Time', { signature: 't', value: 1_798_000_000_000_000n }],
        ['Flag', { signature: 'b', value: true }],
        ['None', { signature: 'as', value: [] }],
      ],
      [['x.service', 7, '/job/1']],
      true,
    ];
    const encoded = encodeMessage({
      type: MESSAGE_REPLY,
      serial: 3,
      replySerial: 2,
      sender: ':1.1',
      signature: 'sasa{sv}a(suo)b',
      body,
    });
    // Two messages in one read, and the second not all there yet.
    const decoded = decodeMessage(Buffer.concat([encoded, encoded.subarray(0, 20)]))!;
    expect(decoded.bytes).toBe(encoded.length);
    expect(decoded.message).toMatchObject({ replySerial: 2, sender: ':1.1' });
    expect(decoded.message.body).toEqual([
      'grüße',
      ['a', 'bc'],
      [
        ['Text', 'x'],
        ['Time', 1_798_000_000_000_000n],
        ['Flag', true],
        ['None', []],
      ],
      [['x.service', 7, '/job/1']],
      true,
    ]);
    for (let end = 0; end < encoded.length; end += 1) {
      expect(decodeMessage(encoded.subarray(0, end))).toBeNull();
    }
  });

  it('refuses what is not D-Bus, too large, or shorter than it says', () => {
    expect(() => decodeMessage(Buffer.from('HTTP/1.1 200 OK\r\n\r\n'))).toThrow(/Not a D-Bus/);
    const large = Buffer.alloc(16);
    large[0] = 0x6c;
    large[3] = 1;
    large.writeUInt32LE(MAX_MESSAGE_BYTES, 4);
    expect(() => decodeMessage(large)).toThrow(/too large/);
    const lying = encodeMessage({
      type: MESSAGE_REPLY,
      serial: 1,
      signature: 's',
      body: ['hello'],
    });
    lying.writeUInt32LE(5000, lying.length - 10);
    expect(() => decodeMessage(lying)).toThrow(/ends early/);
  });
});
