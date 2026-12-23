import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultAlertSettings, type AlertKind } from '@lookout/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AlertEmail, SendResult } from './mailer.ts';
import type { Reading } from './readings.ts';
import { ALERT_SETTINGS_FILE, ALERT_STATE_FILE, AlertService, duration } from './service.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse('2026-12-23T12:00:00Z');

let dataDir: string;
let now: number;
let bad: Map<string, Partial<Reading>>;
let seen: Set<string>;
let sent: { at: number; email: AlertEmail }[];
let answer: SendResult;
let attempts: AlertEmail[];

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'lookout-alerts-'));
  now = START;
  bad = new Map();
  seen = new Set(['site:a', 'site:b', 'disk:/']);
  sent = [];
  attempts = [];
  answer = { ok: true };
});

const open = (dir: string | null = dataDir) =>
  AlertService.open({
    dataDir: dir,
    send: async (email) => {
      attempts.push(email);
      if (answer.ok) sent.push({ at: now, email });
      return answer;
    },
    read: () => ({
      unknown: new Set(),
      readings: [...seen].map((key) => ({
        key,
        kind: key.split(':')[0] as Reading['kind'],
        level: bad.has(key) ? ('bad' as const) : ('ok' as const),
        title: `Problem: ${key}`,
        detail: 'Broken',
        delayMs: 5 * MINUTE,
        ...bad.get(key),
      })),
    }),
    hostName: () => 'home-server',
    dashboardUrl: 'https://lookout.example',
    log: { info: () => undefined, warn: () => undefined },
    now: () => now,
  });

async function on(kinds: Partial<Record<AlertKind, boolean>> = {}): Promise<AlertService> {
  const service = await open();
  await service.save({
    email: 'you@example.com',
    kinds: { ...defaultAlertSettings().kinds, ...kinds },
  });
  return service;
}

/** Checks every 30 seconds for this long, as Lookout does. */
async function pass(service: AlertService, ms: number): Promise<void> {
  for (const end = now + ms; now < end;) {
    now += 30_000;
    await service.check();
  }
}

const titles = () => sent.map(({ email }) => email.variables.title);

describe('when an Alert is sent', () => {
  it('sends one email for a problem that lasts, and no more while it does', async () => {
    const service = await on();
    bad.set('site:a', {});
    await pass(service, 4 * MINUTE);
    expect(sent).toEqual([]);
    await pass(service, 3 * 24 * HOUR);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.at - START).toBeLessThanOrEqual(6 * MINUTE);
    expect(sent[0]!.email).toMatchObject({
      to: 'you@example.com',
      variables: {
        title: 'Problem: site:a',
        hostName: 'home-server',
        problems: [{ title: 'Problem: site:a', detail: 'Broken, for 5 minutes' }],
        fixed: [],
        dashboardUrl: 'https://lookout.example',
      },
    });
  });

  it('says nothing about a blip', async () => {
    const service = await on({ recovery: true });
    for (let i = 0; i < 20; i += 1) {
      bad.set('site:a', {});
      await pass(service, 2 * MINUTE);
      bad.clear();
      await pass(service, 3 * MINUTE);
    }
    expect(sent).toEqual([]);
  });

  it('groups what goes wrong together into one email', async () => {
    const service = await on();
    bad.set('site:a', {});
    await pass(service, MINUTE);
    bad.set('site:b', {});
    bad.set('disk:/', {});
    await pass(service, 30 * MINUTE);
    expect(titles()).toEqual(['3 problems need attention']);
  });

  it('leaves 15 minutes between emails', async () => {
    const service = await on();
    bad.set('site:a', {});
    await pass(service, 4 * MINUTE);
    bad.set('site:b', {});
    await pass(service, HOUR);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.at - sent[0]!.at).toBeGreaterThanOrEqual(15 * MINUTE);
  });

  it('emails about a problem that keeps coming back at most every 6 hours', async () => {
    const service = await on();
    for (const end = now + 12 * HOUR; now < end;) {
      bad.set('site:a', {});
      await pass(service, 20 * MINUTE);
      bad.clear();
      await pass(service, 20 * MINUTE);
    }
    expect(sent).toHaveLength(2);
    expect(sent[1]!.at - sent[0]!.at).toBeGreaterThanOrEqual(6 * HOUR);
  });

  it('treats a flapping problem as one that has not ended', async () => {
    const service = await on({ recovery: true });
    for (let i = 0; i < 100; i += 1) {
      bad.set('site:a', {});
      await pass(service, 2 * MINUTE);
      bad.clear();
      await pass(service, MINUTE);
    }
    expect(titles()).toEqual(['Problem: site:a']);
  });

  it('does not end a problem on a value between amber and red', async () => {
    const service = await on({ recovery: true });
    bad.set('disk:/', {});
    await pass(service, 10 * MINUTE);
    bad.set('disk:/', { level: 'hold' });
    await pass(service, 24 * HOUR);
    bad.set('disk:/', {});
    await pass(service, 24 * HOUR);
    expect(sent).toHaveLength(1);
  });
});

describe('back to normal', () => {
  it('is emailed only when it is on, and only for what was emailed about', async () => {
    for (const recovery of [false, true]) {
      sent = [];
      const service = await on({ recovery });
      bad.set('site:a', {});
      await pass(service, 7 * MINUTE);
      bad.clear();
      await pass(service, HOUR);
      expect(titles()).toEqual(
        recovery ? ['Problem: site:a', 'Back to normal: Problem: site:a'] : ['Problem: site:a'],
      );
      now += 12 * HOUR;
    }
    expect(sent[1]!.email.variables.fixed[0]!.detail).toMatch(/^Over after \d+ minutes$/);
  });

  it('says nothing when the thing itself is gone', async () => {
    const service = await on({ recovery: true });
    bad.set('site:a', {});
    await pass(service, 10 * MINUTE);
    seen.delete('site:a');
    await pass(service, HOUR);
    expect(sent).toHaveLength(1);
  });
});

describe('Settings', () => {
  it('sends nothing without an address', async () => {
    const service = await open();
    bad.set('site:a', {});
    await pass(service, HOUR);
    expect(attempts).toEqual([]);
  });

  it('sends nothing for a kind that is off, and starts when it is turned on', async () => {
    const service = await on({ site: false });
    bad.set('site:a', {});
    bad.set('disk:/', {});
    await pass(service, HOUR);
    expect(titles()).toEqual(['Problem: disk:/']);
    await service.save({
      ...service.info.settings,
      kinds: { ...service.info.settings.kinds, site: true },
    });
    await pass(service, HOUR);
    expect(titles()).toEqual(['Problem: disk:/', 'Problem: site:a']);
  });

  it('are kept across a restart, readable by Lookout alone', async () => {
    await on({ cpu: true, disk: false });
    const { settings } = (await open()).info;
    expect(settings.email).toBe('you@example.com');
    expect(settings.kinds).toMatchObject({ cpu: true, disk: false, site: true });
    expect((await stat(path.join(dataDir, ALERT_SETTINGS_FILE))).mode & 0o777).toBe(0o600);
  });

  it('cannot be saved without a data directory', async () => {
    const service = await open(null);
    expect(service.info.saveable).toBe(false);
    await expect(service.save(defaultAlertSettings())).rejects.toThrow(/data directory/);
  });

  it('ignores damaged files', async () => {
    for (const text of ['not json', 'null', '[]', '{"email":"a, b","kinds":7,"records":[{}]}']) {
      await writeFile(path.join(dataDir, ALERT_SETTINGS_FILE), text);
      await writeFile(path.join(dataDir, ALERT_STATE_FILE), text);
      expect((await open()).info.settings).toEqual(defaultAlertSettings());
    }
  });
});

describe('a restart', () => {
  it('does not send the same problem again', async () => {
    bad.set('site:a', {});
    await pass(await on(), 10 * MINUTE);
    expect(sent).toHaveLength(1);
    await pass(await open(), 24 * HOUR);
    expect(sent).toHaveLength(1);
  });

  it('starts the clock again for a problem not emailed about yet', async () => {
    bad.set('site:a', {});
    await pass(await on(), 4 * MINUTE);
    now += HOUR;
    const service = await open();
    await pass(service, 4 * MINUTE);
    expect(sent).toEqual([]);
  });

  it('writes nothing while there is nothing new', async () => {
    const service = await on();
    await service.check();
    const before = await stat(path.join(dataDir, ALERT_STATE_FILE));
    bad.set('site:a', {});
    await pass(service, 3 * MINUTE);
    expect((await stat(path.join(dataDir, ALERT_STATE_FILE))).ino).toBe(before.ino);
    expect(await readFile(path.join(dataDir, ALERT_STATE_FILE), 'utf8')).not.toContain('site:a');
  });
});

describe('when the email server fails', () => {
  it('tries the very same email again, less and less often, then says it worked', async () => {
    answer = { ok: false, error: 'The email server cannot be reached', uncertain: true };
    const service = await on();
    bad.set('site:a', {});
    await pass(service, 30 * MINUTE);
    expect(attempts.length).toBeGreaterThan(2);
    expect(attempts.length).toBeLessThan(7);
    expect(new Set(attempts.map((email) => JSON.stringify(email))).size).toBe(1);
    expect(service.info.lastError).toBe('The email server cannot be reached');
    answer = { ok: true };
    await pass(service, 2 * HOUR);
    expect(sent).toHaveLength(1);
    expect(service.info).toMatchObject({ lastError: null, lastSentAt: sent[0]!.at });
  });

  it('writes the email again after a refusal', async () => {
    answer = { ok: false, error: 'refused', uncertain: false };
    const service = await on();
    bad.set('site:a', {});
    await pass(service, 20 * MINUTE);
    expect(new Set(attempts.map((email) => email.idempotencyKey)).size).toBe(attempts.length);
  });
});

describe('a test email', () => {
  it('goes to the saved address, at most every 30 seconds', async () => {
    expect(await (await open()).sendTest()).toEqual({ result: 'no-address' });
    const service = await on();
    expect(await service.sendTest()).toEqual({ result: 'sent' });
    expect(sent[0]!.email).toMatchObject({
      to: 'you@example.com',
      variables: { title: 'Alerts are working', problems: [], fixed: [] },
    });
    expect(await service.sendTest()).toEqual({ result: 'limited', retryAfterMs: 30_000 });
    now += 30_000;
    answer = { ok: false, error: 'refused', uncertain: false };
    expect(await service.sendTest()).toEqual({ result: 'failed', error: 'refused' });
    expect(service.info.lastError).toBe('refused');
  });
});

it.each([
  [10_000, '1 minute'],
  [5 * MINUTE, '5 minutes'],
  [119 * MINUTE, '119 minutes'],
  [3 * HOUR, '3 hours'],
  [72 * HOUR, '3 days'],
])('%s ms is %s', (ms, text) => {
  expect(duration(ms)).toBe(text);
});
