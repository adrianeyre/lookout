import { mkdir, symlink, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { caddyLine, caddyLog, type CaddyRequest } from '../../test-support/caddy-log.ts';
import { makeHostRoot } from '../../test/helpers.ts';
import { HostRoot } from '../host-root.ts';
import { caddyJson } from './access-log.ts';
import { AccessLogReader, type LogReaderOptions } from './log-reader.ts';

const T = Date.parse('2026-12-23T12:00:00Z');
const at = (n: number, overrides: Partial<CaddyRequest> = {}): CaddyRequest => ({
  ts: T + n * 1000,
  host: 'shop.example',
  uri: `/${n}`,
  ...overrides,
});

async function reader(files: Record<string, string>, options: Partial<LogReaderOptions> = {}) {
  const root = await makeHostRoot(
    Object.fromEntries(Object.entries(files).map(([name, text]) => [`var/log/${name}`, text])),
  );
  return {
    root,
    reader: new AccessLogReader({
      pattern: path.join(root, 'var/log/*.log'),
      hostRoot: new HostRoot(root),
      format: caddyJson,
      ...options,
    }),
  };
}

describe('AccessLogReader', () => {
  it("lists only the site's requests, newest first, without Lookout's own checks", async () => {
    const { reader: logs } = await reader({
      'access.log': caddyLog([
        at(1),
        at(2, { host: 'other.example' }),
        at(3, { host: 'notshop.example' }),
        at(4, { userAgent: 'Lookout (Hosted Site check)' }),
        at(5, { referer: 'https://shop.example/', host: 'other.example' }),
        at(6, { host: 'Shop.Example:443' }),
      ]),
    });
    const log = await logs.read('shop.example', 'all');
    expect(log).toMatchObject({ source: 'ok', truncated: false });
    expect(log.entries.map((e) => e.path)).toEqual(['/6', '/1']);
  });

  it('leaves out query strings, and shows the visitor behind a local tunnel', async () => {
    const { reader: logs } = await reader({
      'access.log': caddyLog([
        at(1, {
          uri: '/reset?token=secret',
          status: 404,
          remoteIp: '127.0.0.1',
          cfConnectingIp: '192.0.2.7',
          userAgent: 'curl/8.5.0',
        }),
      ]),
    });
    const log = await logs.read('shop.example', 'all');
    expect(log.entries).toEqual([
      {
        ts: T + 1000,
        ip: '192.0.2.7',
        method: 'GET',
        path: '/reset',
        query: true,
        status: 404,
        durationMs: 4.5,
        userAgent: 'curl/8.5.0',
        bot: true,
      },
    ]);
    expect(JSON.stringify(log)).not.toContain('secret');
  });

  it('lists only 4xx and 5xx responses with the errors filter', async () => {
    const { reader: logs } = await reader({
      'access.log': caddyLog([
        at(1),
        at(2, { status: 404 }),
        at(3, { status: 304 }),
        at(4, { status: 502 }),
      ]),
    });
    const log = await logs.read('shop.example', 'errors');
    expect(log.entries.map((e) => e.status)).toEqual([502, 404]);
  });

  it.each([1, 7, 100, 700, 4096])(
    'finds every line whole in chunks of %i bytes',
    async (chunkBytes) => {
      const { reader: logs } = await reader(
        { 'access.log': caddyLog([1, 2, 3, 4, 5].map((n) => at(n, { uri: `/é${n}` }))) },
        { chunkBytes },
      );
      const log = await logs.read('shop.example', 'all');
      expect(log.entries.map((e) => e.path)).toEqual(['/é5', '/é4', '/é3', '/é2', '/é1']);
    },
  );

  it('skips over-long, malformed and unfinished lines', async () => {
    const long = caddyLine(at(2, { uri: `/${'a'.repeat(70_000)}` }));
    const { reader: logs } = await reader(
      {
        'access.log': `${caddyLine(at(1))}\n${long}\nshop.example nonsense\n${caddyLine(at(3))}\n${caddyLine(at(4)).slice(0, 80)}`,
      },
      { chunkBytes: 10_000 },
    );
    const log = await logs.read('shop.example', 'all');
    expect(log.entries.map((e) => e.path)).toEqual(['/3', '/1']);
  });

  it('stops at the limit, merging files by time', async () => {
    const { root, reader: logs } = await reader(
      {
        'a.log': caddyLog([at(1), at(4)]),
        'b.log': caddyLog([at(2), at(3), at(5)]),
        'old.log': caddyLog([at(0)]),
      },
      { limit: 3 },
    );
    await utimes(path.join(root, 'var/log/old.log'), T / 1000, T / 1000);
    const log = await logs.read('shop.example', 'all');
    expect(log.entries.map((e) => e.path)).toEqual(['/5', '/4', '/3']);
    expect(log.truncated).toBe(false);
  });

  it('says when it ran out of bytes to search before the start of the logs', async () => {
    const lines = Array.from({ length: 50 }, (_, n) => at(n, { host: 'other.example' }));
    const { reader: logs } = await reader(
      { 'access.log': caddyLog([at(0), ...lines]) },
      { searchBytes: 4096, chunkBytes: 1024 },
    );
    expect(await logs.read('shop.example', 'all')).toEqual({
      source: 'no-entries',
      entries: [],
      truncated: true,
    });
  });

  it('never follows a link, and says when no log can be read', async () => {
    const { root, reader: logs } = await reader({ 'secret.txt': caddyLog([at(1)]) });
    await symlink(path.join(root, 'var/log/secret.txt'), path.join(root, 'var/log/access.log'));
    expect((await logs.read('shop.example', 'all')).source).toBe('no-logs');
  });

  it('never leaves the Host root through a linked folder', async () => {
    const outside = await makeHostRoot({ 'access.log': caddyLog([at(1)]) });
    const root = await makeHostRoot({ 'etc/hostname': 'h' });
    await mkdir(path.join(root, 'var'), { recursive: true });
    await symlink(outside, path.join(root, 'var/log'));
    const logs = new AccessLogReader({
      pattern: path.join(root, 'var/log/*.log'),
      hostRoot: new HostRoot(root),
      format: caddyJson,
    });
    expect((await logs.read('shop.example', 'all')).source).toBe('no-logs');
  });

  it('joins the same read already running, and reads afresh after it', async () => {
    const { root, reader: logs } = await reader({ 'access.log': caddyLog([at(1)]) });
    const first = logs.read('shop.example', 'all');
    expect(logs.read('shop.example', 'all')).toBe(first);
    await first;
    await writeFile(path.join(root, 'var/log/access.log'), caddyLog([at(1), at(2)]));
    expect((await logs.read('shop.example', 'all')).entries).toHaveLength(2);
  });
});
