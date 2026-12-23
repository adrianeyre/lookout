import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { alertMailer, type AlertEmail } from './mailer.ts';

const KEY = 'ek_test_secret';
const EMAIL: AlertEmail = {
  to: 'you@example.com',
  idempotencyKey: 'one',
  variables: { title: 'T', hostName: 'h', sentAt: 'now', problems: [], fixed: [] },
};

let server: Server;
let url: string;
let status: number;
let requests: { url: string | undefined; headers: IncomingHttpHeaders; body: string }[];

beforeEach(async () => {
  status = 202;
  requests = [];
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      requests.push({ url: request.url, headers: request.headers, body });
      if (status === 0) return;
      response.writeHead(status, { location: '/elsewhere' }).end('{"message":"internal detail"}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  server.closeAllConnections();
  server.close();
});

it('sends the template with its variables, the key and the idempotency key', async () => {
  expect(await alertMailer({ url, apiKey: KEY })(EMAIL)).toEqual({ ok: true });
  expect(requests[0]).toMatchObject({
    url: '/v1/messages',
    headers: { authorization: `Bearer ${KEY}`, 'idempotency-key': 'one' },
  });
  expect(JSON.parse(requests[0]!.body)).toEqual({
    to: ['you@example.com'],
    templateSlug: 'lookout-alert',
    variables: EMAIL.variables,
  });
});

it.each([
  [401, false],
  [404, false],
  [422, false],
  [429, false],
  [500, true],
])('HTTP %s is an error that names no secret or server detail', async (code, uncertain) => {
  status = code;
  const outcome = await alertMailer({ url, apiKey: KEY })(EMAIL);
  expect(outcome).toMatchObject({ ok: false, uncertain });
  expect(JSON.stringify(outcome)).not.toMatch(/ek_test|internal detail|127\.0\.0\.1/);
});

it('never follows a redirect, and gives up on a server that does not answer', async () => {
  status = 307;
  expect(await alertMailer({ url, apiKey: KEY })(EMAIL)).toMatchObject({ ok: false });
  expect(requests).toHaveLength(1);
  status = 0;
  expect(await alertMailer({ url, apiKey: KEY }, 50)(EMAIL)).toMatchObject({
    ok: false,
    uncertain: true,
  });
});
