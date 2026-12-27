import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { STOPPED_FILE, StoppedStore } from './stopped-store.ts';

const folder = () => mkdtemp(path.join(tmpdir(), 'lookout-stopped-'));
const A = { name: 'a.service', description: 'A' };
const B = { name: 'b.service', description: 'B' };

describe('Host Services stopped through Lookout', () => {
  it('are kept across a restart, and forgotten when removed', async () => {
    const dir = await folder();
    const log = { warn: vi.fn() };
    const store = await StoppedStore.open(dir, log);
    expect(store.all).toEqual([]);
    await store.add([A, B]);
    expect((await StoppedStore.open(dir, log)).all).toEqual([A, B]);
    await store.remove(['a.service', 'never.service']);
    expect((await StoppedStore.open(dir, log)).all).toEqual([B]);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it.each(['', '{', 'null', '[]', '{"stopped":{}}', '\0\0'])(
    'start empty from the damaged file %j',
    async (text) => {
      const dir = await folder();
      await writeFile(path.join(dir, STOPPED_FILE), text);
      const log = { warn: vi.fn() };
      const store = await StoppedStore.open(dir, log);
      expect(store.all).toEqual([]);
      expect(log.warn).toHaveBeenCalledOnce();
      await store.add([A]);
      expect(JSON.parse(await readFile(path.join(dir, STOPPED_FILE), 'utf8'))).toEqual({
        stopped: [A],
      });
    },
  );

  it('leave out saved entries that are not Host Services', async () => {
    const dir = await folder();
    const stopped = [A, { name: '../x', description: '' }, { name: 'c.service' }, null, 3];
    await writeFile(path.join(dir, STOPPED_FILE), JSON.stringify({ stopped }));
    expect((await StoppedStore.open(dir, { warn: vi.fn() })).all).toEqual([A]);
  });

  it('are kept in memory when they cannot be written, or there is no folder', async () => {
    const dir = await folder();
    await mkdir(path.join(dir, STOPPED_FILE));
    const log = { warn: vi.fn() };
    const store = await StoppedStore.open(dir, log);
    await store.add([A]);
    expect(store.all).toEqual([A]);
    expect(log.warn).toHaveBeenCalled();
    const none = await StoppedStore.open(null, log);
    await none.add([B]);
    expect(none.all).toEqual([B]);
  });
});
