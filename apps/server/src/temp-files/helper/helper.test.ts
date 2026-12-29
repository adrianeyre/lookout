import { utimesSync } from 'node:fs';
import { createServer } from 'node:net';
import { execFileSync } from 'node:child_process';
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TempAge, TempReport } from '@lookout/shared';
import { TempFilesHelper, mountPoints, type TempHelperOptions } from './helper.ts';
import { MAX_KEEP, parseTempRequest, tempItemOf } from './protocol.ts';

const DAY = 24 * 60 * 60_000;
let dir: string;
let mountinfo: string;
const logged: object[] = [];

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'lookout-temp-'));
  await mkdir(path.join(dir, 'tmp'));
  await mkdir(path.join(dir, 'var/tmp'), { recursive: true });
  mountinfo = path.join(dir, 'mountinfo');
  await writeFile(mountinfo, '22 1 8:1 / / rw - ext4 /dev/sda1 rw\n');
  logged.length = 0;
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/** ctime cannot be set, so "old" is the helper's clock moved on from when the files were made. */
const helper = (daysOn: number, options: Partial<TempHelperOptions> = {}) =>
  new TempFilesHelper({
    mountedAt: (folder) => path.join(dir, folder),
    log: { info: (fields) => logged.push(fields), warn: (fields) => logged.push(fields) },
    now: () => Date.now() + daysOn * DAY,
    mountinfo,
    ...options,
  });

async function put(hostPath: string, bytes = 5000) {
  const target = path.join(dir, hostPath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, Buffer.alloc(bytes, 1));
  return target;
}
const left = async (folder = 'tmp') => (await readdir(path.join(dir, folder))).sort();

async function report(daysOn: number, keep: string[] = [], options = {}): Promise<TempReport> {
  const response = await helper(daysOn, options).report(keep);
  if (!response.ok) throw new Error(response.error);
  return response.report;
}
const paths = (from: TempReport, days: TempAge) =>
  from.choices
    .find((choice) => choice.days === days)!
    .largest.map((item) => item.path)
    .sort();

describe('temp files helper: report', () => {
  it('says what each folder holds, and what each age would delete, largest first', async () => {
    await put('tmp/small.log', 100);
    await put('tmp/build/a/big.bin', 200_000);
    await put('var/tmp/cache.bin', 50_000);
    const eight = await report(8);
    expect(eight.folders.map(({ path, count }) => [path, count])).toEqual([
      ['/tmp', 2],
      ['/var/tmp', 1],
    ]);
    expect(eight.choices.map(({ days, count }) => [days, count])).toEqual([
      [1, 3],
      [7, 3],
      [30, 0],
    ]);
    const week = eight.choices[1]!;
    expect(week.largest.map(({ path, folder }) => [path, folder])).toEqual([
      ['/tmp/build', true],
      ['/var/tmp/cache.bin', false],
      ['/tmp/small.log', false],
    ]);
    expect(week.largest[0]!.bytes).toBeGreaterThanOrEqual(200_000);
    expect(week.bytes).toBe(eight.folders[0]!.bytes + eight.folders[1]!.bytes);
    expect(eight.partial).toBe(false);
  });

  it('deletes nothing', async () => {
    await put('tmp/old');
    await report(100);
    expect(await left()).toEqual(['old']);
  });

  it('skips a temporary folder the Host does not have, or that is a link to the other', async () => {
    await rm(path.join(dir, 'var/tmp'), { recursive: true });
    await put('tmp/a');
    expect((await report(8)).folders.map((f) => f.path)).toEqual(['/tmp']);
    await symlink(path.join(dir, 'tmp'), path.join(dir, 'var/tmp'));
    expect((await report(8)).folders.map((f) => f.path)).toEqual(['/tmp']);
  });
});

describe('temp files helper: purge', () => {
  it('deletes files and folders nothing has used for that long, and says what it freed', async () => {
    await put('tmp/build/deep/er/file', 200_000);
    await put('tmp/build/.hidden');
    await mkdir(path.join(dir, 'tmp/empty'));
    await put('var/tmp/cache');
    const due = (await report(8)).choices[1]!;
    const done = await helper(8).purge(7, []);
    expect(done).toEqual({ ok: true, count: 3, bytes: due.bytes, failed: 0 });
    expect(await left()).toEqual([]);
    expect(await left('var/tmp')).toEqual([]);
    expect(await left('.')).toEqual(['mountinfo', 'tmp', 'var']);
  });

  it('keeps everything used within the age', async () => {
    await put('tmp/recent');
    expect(await helper(6).purge(7, [])).toMatchObject({ count: 0 });
    expect(await left()).toEqual(['recent']);
  });

  it('keeps a whole folder when any one file in it was used', async () => {
    await put('tmp/app/old');
    const used = await put('tmp/app/sub/used');
    const recently = new Date(Date.now() + 7.5 * DAY);
    await utimes(used, recently, new Date(0));
    expect(await helper(8).purge(7, [])).toMatchObject({ count: 0 });
    expect(await left('tmp/app')).toEqual(['old', 'sub']);
  });

  it('goes by when a file arrived, not only by the old date it was unpacked with', async () => {
    const unpacked = await put('tmp/unpacked');
    await utimes(unpacked, new Date(0), new Date(0));
    expect(await helper(0).purge(1, [])).toMatchObject({ count: 0 });
    expect(await left()).toEqual(['unpacked']);
  });

  it('deletes a link, never what it points to', async () => {
    const outside = path.join(dir, 'precious');
    await mkdir(outside);
    await writeFile(path.join(outside, 'file'), 'keep me');
    await symlink(outside, path.join(dir, 'tmp/link'));
    await mkdir(path.join(dir, 'tmp/folder'));
    await symlink(outside, path.join(dir, 'tmp/folder/link'));
    expect(await helper(8).purge(7, [])).toMatchObject({ count: 2, failed: 0 });
    expect(await left()).toEqual([]);
    expect(await readdir(outside)).toEqual(['file']);
  });

  it.each([
    'systemd-private-abc-cron.service-x',
    'snap-private-tmp',
    '.X11-unix',
    '.ICE-unix',
    '.X0-lock',
    'podman-run-1000',
    'lost+found',
  ])('always keeps %s', async (name) => {
    await put(`tmp/${name}/file`);
    expect(await helper(100).purge(1, [])).toMatchObject({ count: 0 });
    expect(await left()).toEqual([name]);
  });

  it('keeps what it is told Containers mount', async () => {
    await put('tmp/mounted/file');
    await put('tmp/other');
    expect(paths(await report(8, ['/tmp/mounted']), 7)).toEqual(['/tmp/other']);
    await helper(8).purge(7, ['/tmp/mounted']);
    expect(await left()).toEqual(['mounted']);
  });

  it('keeps a folder holding a socket or a pipe', async () => {
    await mkdir(path.join(dir, 'tmp/s'));
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(path.join(dir, 'tmp/s/x'), resolve));
    await mkdir(path.join(dir, 'tmp/pipe'));
    execFileSync('mkfifo', [path.join(dir, 'tmp/pipe/p')]);
    try {
      expect(await helper(8).purge(7, [])).toMatchObject({ count: 0 });
      expect(await left()).toEqual(['pipe', 's']);
    } finally {
      server.close();
    }
  });

  it('keeps a folder with something mounted in it, on the same disc too', async () => {
    await put('tmp/job/my data/file');
    await put('tmp/plain');
    const point = path.join(dir, 'tmp/job/my data').replaceAll(' ', '\\040');
    await writeFile(mountinfo, `40 22 8:1 /srv/data ${point} rw - ext4 /dev/sda1 rw\n`);
    expect(await helper(8).purge(7, [])).toMatchObject({ count: 1 });
    expect(await left()).toEqual(['job']);
    expect(await left('tmp/job/my data')).toEqual(['file']);
  });

  it('deletes nothing when it cannot tell what is mounted', async () => {
    await put('tmp/old');
    const response = await helper(8, { mountinfo: path.join(dir, 'missing') }).purge(7, []);
    expect(response).toEqual({
      ok: false,
      code: 'failed',
      error: 'The temporary files could not be purged.',
    });
    expect(await left()).toEqual(['old']);
  });

  it('counts a hard-linked file once, only when all its names go, and deletes them all', async () => {
    const one = await put('tmp/job/one', 100_000);
    await link(one, path.join(dir, 'tmp/job/two'));
    const shared = await put('tmp/half/one', 100_000);
    await link(shared, path.join(dir, 'elsewhere'));
    const { largest } = (await report(8)).choices[1]!;
    expect(largest.map((item) => item.path)).toEqual(['/tmp/job', '/tmp/half']);
    expect(largest[0]!.bytes).toBeLessThan(150_000);
    expect(largest[1]!.bytes).toBeLessThan(50_000);
    expect(await helper(8).purge(7, [])).toMatchObject({ count: 2, failed: 0 });
    expect(await left()).toEqual([]);
    expect((await lstat(path.join(dir, 'elsewhere'))).size).toBe(100_000);
  });

  it('keeps an item it could not walk whole, and says the report is partial', async () => {
    await put('tmp/deep/1/2/3/file');
    await put('tmp/plain');
    const limits = { limits: { depth: 2 } };
    const partial = await report(8, [], limits);
    expect(partial.partial).toBe(true);
    expect(paths(partial, 7)).toEqual(['/tmp/plain']);
    await helper(8, limits).purge(7, []);
    expect(await left()).toEqual(['deep']);
    expect(await helper(8, { limits: { entries: 1 } }).purge(7, [])).toMatchObject({ count: 0 });
    expect(await left()).toEqual(['deep']);
  });

  it('keeps what is used between looking and deleting', async () => {
    const file = await put('tmp/race/file');
    const later = new Date(Date.now() + 8 * DAY);
    let calls = 0;
    // The clock is read at the start, for each of the two entries, then before deleting.
    const now = () => {
      calls += 1;
      if (calls === 4) utimesSync(file, later, later);
      return Date.now() + 8 * DAY;
    };
    expect(await helper(8, { now }).purge(7, [])).toMatchObject({ count: 0, failed: 1 });
    expect(calls).toBe(4);
    expect(await left('tmp/race')).toEqual(['file']);
  });

  // Root ignores file modes, so there is nothing to refuse it.
  it.skipIf(process.getuid?.() === 0)('counts and logs what could not be deleted', async () => {
    await put('tmp/locked/file');
    await put('tmp/plain');
    await chmod(path.join(dir, 'tmp/locked'), 0o500);
    expect(await helper(8).purge(7, [])).toMatchObject({ count: 1, failed: 1 });
    expect(logged).toContainEqual({ path: '/tmp/locked', code: 'EACCES' });
    await chmod(path.join(dir, 'tmp/locked'), 0o700);
  });

  it('does one thing at a time', async () => {
    const one = helper(8);
    const [first, second] = await Promise.all([one.purge(7, []), one.report([])]);
    expect(first.ok).toBe(true);
    expect(second).toMatchObject({ ok: false, code: 'busy' });
    expect((await one.report([])).ok).toBe(true);
  });
});

describe('temp files helper: requests', () => {
  it('accepts a report and a purge at an age from the list', () => {
    expect(parseTempRequest('{"op":"report","keep":[]}')).toEqual({ op: 'report', keep: [] });
    expect(parseTempRequest('{"op":"purge","olderThanDays":7,"keep":["/tmp/a b"]}')).toEqual({
      op: 'purge',
      olderThanDays: 7,
      keep: ['/tmp/a b'],
    });
  });

  it.each([
    'nonsense',
    'null',
    '[]',
    '{"op":"report"}',
    '{"op":"delete","keep":[]}',
    '{"op":"report","keep":[],"path":"/etc"}',
    '{"op":"purge","keep":[]}',
    '{"op":"purge","olderThanDays":0,"keep":[]}',
    '{"op":"purge","olderThanDays":-1,"keep":[]}',
    '{"op":"purge","olderThanDays":"7","keep":[]}',
    '{"op":"purge","olderThanDays":7,"keep":[],"path":"/etc"}',
    '{"op":"purge","olderThanDays":7,"keep":["/etc/passwd"]}',
    '{"op":"purge","olderThanDays":7,"keep":["/tmp/../etc"]}',
    JSON.stringify({ op: 'report', keep: Array.from({ length: MAX_KEEP + 1 }, () => '/tmp/a') }),
  ])('refuses %s', (line) => {
    expect(parseTempRequest(line)).toBeNull();
  });

  it('finds the item a mounted path is in', () => {
    expect(tempItemOf('/tmp/a/b/c')).toBe('/tmp/a');
    expect(tempItemOf('/var/tmp/x')).toBe('/var/tmp/x');
    for (const other of ['/tmp', '/tmp/', '/tmpfoo/a', '/srv/tmp/a', '/tmp/..', '']) {
      expect(tempItemOf(other), other).toBeNull();
    }
  });

  it('reads mount points, with their octal escapes', () => {
    const text = '1 0 8:1 / / rw - ext4 a rw\n2 1 0:5 / /tmp/a\\040b rw shared:1 - tmpfs t rw\n';
    expect([...mountPoints(text)]).toEqual(['/', '/tmp/a b']);
  });
});
