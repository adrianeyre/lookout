import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultAlertSettings, type AlertsInfo } from '@lookout/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeDocker } from '../test-support/fake-docker.ts';
import { TEST_PASSWORD, testConfig } from '../test/helpers.ts';
import type { AlertEmail } from './alerts/mailer.ts';
import { buildApp, type AppOptions } from './app.ts';

const HOST = 'lookout.test';
const ORIGIN = `http://${HOST}`;
const EMAIL = { url: 'https://mail.example', apiKey: 'ek_very_secret' };

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function start(options: Partial<AppOptions> = {}) {
  app = await buildApp({
    config: testConfig({
      dataDir: await mkdtemp(path.join(tmpdir(), 'lookout-data-')),
      email: EMAIL,
    }),
    docker: new FakeDocker(),
    webDistDir: '/nonexistent',
    startSampler: false,
    startSiteMonitor: false,
    startFolderScanner: false,
    startSiteStats: false,
    ...options,
  });
  await app.ready();
  const instance = app;
  const call = (method: 'GET' | 'POST', url: string, payload?: object, headers = {}) =>
    instance.inject({
      method,
      url,
      headers: { host: HOST, origin: ORIGIN, ...headers },
      ...(payload ? { payload } : {}),
    });
  const login = await call('POST', '/api/login', { password: TEST_PASSWORD });
  const cookie = String(login.headers['set-cookie']).split(';')[0]!;
  return {
    anonymous: call,
    api: (method: 'GET' | 'POST', url: string, payload?: object, headers = {}) =>
      call(method, url, payload, { cookie, ...headers }),
  };
}

const settings = (email = 'you@example.com') => ({ ...defaultAlertSettings(), email });

describe('/api/alerts', () => {
  it('needs a session, and this origin to change anything', async () => {
    const { anonymous, api } = await start();
    expect((await anonymous('GET', '/api/alerts')).statusCode).toBe(401);
    expect((await anonymous('POST', '/api/alerts', settings())).statusCode).toBe(401);
    expect((await anonymous('POST', '/api/alerts/test')).statusCode).toBe(401);
    const forged = { origin: 'http://evil.example' };
    expect((await api('POST', '/api/alerts', settings(), forged)).statusCode).toBe(403);
    expect((await api('POST', '/api/alerts/test', undefined, forged)).statusCode).toBe(403);
  });

  it('saves the choices, and never shows the key or the server', async () => {
    const { api } = await start();
    const before = await api('GET', '/api/alerts');
    expect(before.json<AlertsInfo>()).toEqual({
      configured: true,
      saveable: true,
      settings: defaultAlertSettings(),
      lastSentAt: null,
      lastError: null,
    });
    expect((await api('POST', '/api/alerts', settings())).statusCode).toBe(200);
    const after = await api('GET', '/api/alerts');
    expect(after.json<AlertsInfo>().settings).toEqual(settings());
    expect(after.body).not.toMatch(/ek_very_secret|mail\.example/);
  });

  it('refuses anything but one address and every kind', async () => {
    const { api } = await start();
    for (const body of [
      settings('nope'),
      settings('a@example.com, b@example.com'),
      { email: 'you@example.com' },
      { ...settings(), kinds: { site: true } },
    ]) {
      expect((await api('POST', '/api/alerts', body)).statusCode, JSON.stringify(body)).toBe(400);
    }
    expect((await api('POST', '/api/alerts', settings(''))).statusCode).toBe(200);
  });

  it('says there is nowhere to keep them without a data directory', async () => {
    const { api } = await start({ config: testConfig() });
    expect((await api('GET', '/api/alerts')).json()).toMatchObject({
      configured: false,
      saveable: false,
    });
    expect((await api('POST', '/api/alerts', settings())).statusCode).toBe(409);
    expect((await api('POST', '/api/alerts/test')).statusCode).toBe(409);
  });

  it('sends a test email to the saved address only', async () => {
    const sent: AlertEmail[] = [];
    const { api } = await start({
      sendAlert: async (email) => {
        sent.push(email);
        return { ok: true };
      },
    });
    expect((await api('POST', '/api/alerts/test')).statusCode).toBe(409);
    await api('POST', '/api/alerts', settings());
    expect((await api('POST', '/api/alerts/test', { to: 'x@example.com' })).statusCode).toBe(200);
    expect(sent.map((email) => email.to)).toEqual(['you@example.com']);
    expect((await api('POST', '/api/alerts/test')).statusCode).toBe(429);
  });

  it('says why a test email was not sent', async () => {
    const { api } = await start({
      sendAlert: async () => ({ ok: false, error: 'No such template', uncertain: false }),
    });
    await api('POST', '/api/alerts', settings());
    const response = await api('POST', '/api/alerts/test');
    expect(response.statusCode).toBe(502);
    expect(response.json()).toEqual({ error: 'No such template' });
    expect((await api('GET', '/api/alerts')).json()).toMatchObject({
      lastError: 'No such template',
    });
  });
});
