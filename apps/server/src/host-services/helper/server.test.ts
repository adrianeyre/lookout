import { mkdtemp, rm, stat } from 'node:fs/promises';
import { connect, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_KNOWN, MAX_REQUEST_BYTES, parseRequest } from './protocol.ts';
import { createHelperServer, listen } from './server.ts';

let dir: string;
let socketPath: string;
let server: Server;
const list = vi.fn(() => Promise.resolve({ ok: true as const, services: [] }));
const act = vi.fn(() =>
  Promise.resolve({
    ok: true as const,
    name: 'a.service',
    state: 'stopped' as const,
    stopped: [],
  }),
);
const log = { info: vi.fn(), warn: vi.fn() };

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'lookout-helper-'));
  socketPath = path.join(dir, 'helper.sock');
  server = createHelperServer({ list, act }, log, { requestTimeoutMs: 150 });
  await listen(server, socketPath);
  list.mockClear();
  act.mockClear();
});
afterEach(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

/** Sends raw bytes and resolves with everything that came back before the close. */
function send(...parts: (string | Buffer)[]): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(socketPath);
    let answer = '';
    socket.on('data', (chunk) => (answer += chunk.toString()));
    socket.on('error', () => undefined);
    socket.on('close', () => resolve(answer));
    for (const part of parts) socket.write(part);
  });
}

describe("the helper's socket", () => {
  it('answers one request a connection, and only its owner and group may open it', async () => {
    expect((await stat(socketPath)).mode & 0o777).toBe(0o660);
    expect(JSON.parse(await send('{"op":"list","known":["a.service"]}\n'))).toEqual({
      ok: true,
      services: [],
    });
    expect(list).toHaveBeenCalledWith(['a.service']);
    // Split across packets, with a second request that is never read.
    await send(
      '{"op":"action","action":"stop",',
      '"name":"a.service"}\n{"op":"list","known":[]}\n',
    );
    expect(act).toHaveBeenCalledExactlyOnceWith('stop', 'a.service');
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('refuses malformed, oversized and slow requests, and goes on answering', async () => {
    const refused = expect.stringContaining('"code":"bad-request"') as string;
    expect(await send('nonsense\n')).toEqual(refused);
    expect(await send(Buffer.from([0xff, 0x00, 0x0a]))).toEqual(refused);
    expect(await send('x'.repeat(MAX_REQUEST_BYTES + 1))).toEqual(refused);
    const slow = send('{"op":"list"');
    expect(await send('{"op":"list","known":[]}\n')).toContain('"ok":true');
    expect(await slow).toEqual(refused);
    expect(act).not.toHaveBeenCalled();
  });

  it('starts again over the socket a previous run left', async () => {
    const again = createHelperServer({ list, act }, log);
    await listen(again, socketPath);
    expect(await send('{"op":"list","known":[]}\n')).toContain('"ok":true');
    again.close();
  });
});

describe('requests', () => {
  it.each([
    'null',
    '[]',
    '"list"',
    '{}',
    '{"op":"list"}',
    '{"op":"list","known":"a.service"}',
    '{"op":"list","known":["a.socket"]}',
    '{"op":"enable","name":"a.service"}',
    '{"op":"action","action":"kill","name":"a.service"}',
    '{"op":"action","action":"mask","name":"a.service"}',
    '{"op":"action","action":["stop"],"name":"a.service"}',
    '{"op":"action","action":"stop"}',
    '{"op":"action","action":"stop","name":"a.service","mode":"replace"}',
    '{"op":"action","action":"stop","name":"a.service","__proto__":{}}',
    ...[
      'a',
      'a.socket',
      'a.target',
      'a.service.d',
      '../a.service',
      'a b.service',
      'a*.service',
      'a@.service',
      '@a.service',
      '.service',
      'a.service\\n',
      'é.service',
      `${'a'.repeat(250)}.service`,
    ].map((name) => `{"op":"action","action":"stop","name":"${name}"}`),
  ])('refuses %s', (line) => {
    expect(parseRequest(line)).toBeNull();
  });

  it('accepts every form of name systemd uses, and a limited list', () => {
    for (const name of [
      'a.service',
      'getty@tty1.service',
      'snap.app.daemon.service',
      'systemd-fsck@dev-disk-by\\x2duuid-1A.service',
    ]) {
      expect(parseRequest(JSON.stringify({ op: 'action', action: 'stop', name }))).toEqual({
        op: 'action',
        action: 'stop',
        name,
      });
    }
    const known = Array.from({ length: MAX_KNOWN }, (_, i) => `a${i}.service`);
    expect(parseRequest(JSON.stringify({ op: 'list', known }))).not.toBeNull();
    known.push('b.service');
    expect(parseRequest(JSON.stringify({ op: 'list', known }))).toBeNull();
  });
});
