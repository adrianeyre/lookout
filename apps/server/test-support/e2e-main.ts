/**
 * The server as Playwright runs it: the real app, a fixture Host root and the fake Docker.
 * Seeds LOOKOUT_HOST_ROOT from e2e/fixtures/host so tests can change files while it runs,
 * and adds /__e2e routes so tests can drive the fake Docker. Never part of the Image.
 */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LogLine } from '@lookout/shared';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import type { InspectedContainer } from '../src/docker/parse.ts';
import { HostRoot } from '../src/host-root.ts';
import { FakeDocker, makeContainer } from './fake-docker.ts';
import { FAKE_SITE_MODES, FakeSite, makeCertificate, type FakeSiteMode } from './fake-site.ts';
import { FIXTURE_LOGS, fixtureContainers } from './e2e-fixtures.ts';
import { caddyLog } from './caddy-log.ts';
import { HostServicesHelper } from '../src/host-services/helper/helper.ts';
import { ProtectedServices } from '../src/host-services/helper/protection.ts';
import {
  createHelperServer,
  createLineServer,
  listen,
} from '../src/host-services/helper/server.ts';
import { TempFilesHelper } from '../src/temp-files/helper/helper.ts';
import { parseTempRequest } from '../src/temp-files/helper/protocol.ts';
import { FakeSystemBus } from './fake-system-bus.ts';
import { cgroupFiles, processFiles, systemdHost } from './systemd-host.ts';

const fixture = fileURLToPath(new URL('../../../e2e/fixtures/host/', import.meta.url));
// The e2e hash is cheap on purpose, so sign-ins stay quick (#124 allows it only here).
const config = loadConfig(process.env, { allowCheapPasswordHash: true });

if (process.env.LOOKOUT_E2E_SEED === '1') {
  await rm(config.hostRoot, { recursive: true, force: true });
  await mkdir(config.hostRoot, { recursive: true });
  await cp(fixture, config.hostRoot, { recursive: true });
  // Made-up folders for the Largest folders Widget, written here rather than kept in Git.
  const folders: Record<string, number> = {
    'srv/media/films/one.mkv': 900_000,
    'srv/media/films/two.mkv': 700_000,
    'srv/media/music/album.flac': 100_000,
    'var/lib/docker/volumes/shop_db/data': 600_000,
    'var/lib/docker/volumes/shop_db/wal': 500_000,
    'opt/backups/monday.tar': 300_000,
    'opt/backups/tuesday.tar': 300_000,
  };
  for (const [file, bytes] of Object.entries(folders)) {
    const target = path.join(config.hostRoot, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, Buffer.alloc(bytes, 7));
  }
  // The Software page's nvm tree (#35), written here because Git ignores node_modules folders.
  const nvm = path.join(config.hostRoot, config.nvmDir);
  const nvmFiles: Record<string, string> = {
    'alias/default': '26\n',
    'versions/node/v26.13.1/lib/node_modules/npm/package.json': '{"name":"npm","version":"11.9.0"}',
    'versions/node/v26.13.1/lib/node_modules/pnpm/package.json':
      '{"name":"pnpm","version":"12.25.1"}',
    'versions/node/v24.11.0/lib/node_modules/npm/package.json': '{"name":"npm","version":"11.6.1"}',
  };
  for (const [file, text] of Object.entries(nvmFiles)) {
    await mkdir(path.dirname(path.join(nvm, file)), { recursive: true });
    await writeFile(path.join(nvm, file), text);
  }
  // The Services page: two running Host Services, and a Container, which is not one.
  const bootSeconds = Math.floor(Date.now() / 1000) - 3 * 86_400;
  const systemd: Record<string, string> = {
    ...systemdHost(),
    ...cgroupFiles('/system.slice/cron.service', { memory: 3_400_000 }),
    ...cgroupFiles('/system.slice/ssh.service', { memory: 6_100_000 }),
    ...cgroupFiles(`/system.slice/docker-${'a'.repeat(64)}.scope`),
    ...processFiles(4001, '/../cron.service', 5000, 'cron'),
    ...processFiles(4002, '/../ssh.service', 5000, 'sshd'),
    'usr/lib/systemd/system/cron.service':
      '[Unit]\nDescription=Scheduled jobs\nDocumentation=man:cron(8) https://cron.example/\n[Service]\nRestart=on-failure\n[Install]\nWantedBy=multi-user.target\n',
    'usr/lib/systemd/system/default.target': '[Unit]\nRequires=multi-user.target\n',
    'usr/lib/systemd/system/multi-user.target': '[Unit]\n',
    'etc/systemd/system/multi-user.target.wants/cron.service': '',
    'sys/fs/cgroup/system.slice/cron.service/memory.peak': '9000000\n',
    'sys/fs/cgroup/system.slice/cron.service/memory.max': '3500000\n',
    'sys/fs/cgroup/system.slice/cron.service/memory.events': 'oom_kill 0\n',
    'sys/fs/cgroup/system.slice/cron.service/pids.current': '1\n',
    'usr/lib/systemd/system/ssh.service': '[Unit]\nDescription=OpenSSH server\n',
  };
  for (const [file, text] of Object.entries(systemd)) {
    const target = path.join(config.hostRoot, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, text);
  }
  const stat = path.join(config.hostRoot, 'proc/stat');
  await writeFile(
    stat,
    (await readFile(stat, 'utf8')).replace(/^btime .*$/m, `btime ${bootSeconds}`),
  );
  // Site Stats: today's requests for the shop site (shop-web-1's lookout.url), as Caddy logs
  // them: 3 human visitors with 5 page views between them, and 2 bot requests.
  if (config.dataDir) await rm(config.dataDir, { recursive: true, force: true });
  const host = `store.example:${config.port + 1000}`;
  const at = Date.now() - 60_000;
  const log = caddyLog([
    { ts: at, host, remoteIp: '192.0.2.1', uri: '/' },
    { ts: at, host, remoteIp: '192.0.2.1', uri: '/products?session=abc' },
    { ts: at, host, remoteIp: '192.0.2.2', uri: '/', referer: 'https://news.example/story' },
    { ts: at, host, remoteIp: '192.0.2.2', uri: '/about' },
    { ts: at, host, remoteIp: '2001:db8:5:6::1', uri: '/' },
    { ts: at, host, remoteIp: '2001:db8:5:6::1', uri: '/logo.png', contentType: 'image/png' },
    { ts: at, host, remoteIp: '66.249.66.1', userAgent: 'Googlebot/2.1', uri: '/' },
    { ts: at, host, remoteIp: '198.51.100.4', userAgent: 'curl/8.5.0', uri: '/', status: 404 },
  ]);
  await mkdir(path.join(config.hostRoot, 'var/log/caddy'), { recursive: true });
  await writeFile(path.join(config.hostRoot, 'var/log/caddy/access.log'), log);
}

/**
 * Reads the fixture Host root, except that a test can set a filesystem's usage % in
 * .e2e-statfs.json (for example {"/": 91}), which a real temporary directory cannot do.
 */
class FixtureHostRoot extends HostRoot {
  override async statfs(hostPath: string) {
    const real = await super.statfs(hostPath);
    let overrides: Record<string, number> = {};
    try {
      overrides = JSON.parse(await readFile(this.path('.e2e-statfs.json'), 'utf8')) as Record<
        string,
        number
      >;
    } catch {
      // No overrides.
    }
    const percent = overrides[hostPath];
    if (percent === undefined) return real;
    const blocks = 1_000_000n;
    const free = BigInt(Math.round(1_000_000 * (1 - percent / 100)));
    return { ...real, blocks, bfree: free, bavail: free, bsize: 4096n };
  }
}

// Hosted Sites to check (ports match e2e/server.ts): shop-web-1's lookout.url, and an https
// one from LOOKOUT_SITES whose certificate expires in 5 days.
const secureCert = makeCertificate('secure.example', 5);
const sites = {
  http: new FakeSite({ port: config.port + 1000, slowMs: 600 }),
  https: new FakeSite({ port: config.port + 2000, slowMs: 600, tls: secureCert }),
};
await Promise.all([sites.http.start(), sites.https.start()]);
const shopSiteUrl = `http://store.example:${config.port + 1000}/`;

const docker = new FakeDocker();
function seedDocker() {
  docker.reset(fixtureContainers(Date.now(), shopSiteUrl));
  // Two volumes no Container uses, for the Unused volumes Widget (ADR-0015).
  docker.volumes.clear();
  for (const [name, bytes] of [
    ['old_cache', 12_000_000],
    ['stray_data', 3_000_000],
  ] as const) {
    docker.volumes.set(name, {
      name,
      driver: 'local',
      createdAt: Date.parse('2026-11-20T10:00:00Z'),
      project: null,
      bytes,
    });
  }
  // Two Images no Container uses, one with two tags and one untagged, for the Images Widget
  // (ADR-0016). The Containers' own Images are listed too.
  docker.images.clear();
  docker.images.set(`sha256:${'b'.repeat(64)}`, {
    id: `sha256:${'b'.repeat(64)}`,
    repoTags: ['redis:7', 'redis:latest'],
    repoDigests: ['redis@sha256:' + 'c'.repeat(64)],
    createdAt: Date.parse('2026-11-28T10:00:00Z'),
    sizeBytes: 41_000_000,
  });
  docker.images.set(`sha256:${'d'.repeat(64)}`, {
    id: `sha256:${'d'.repeat(64)}`,
    repoTags: [],
    repoDigests: [],
    createdAt: Date.parse('2026-11-01T10:00:00Z'),
    sizeBytes: 7_000_000,
  });
  for (const { id, line } of FIXTURE_LOGS) docker.appendLog(id, line);
}
seedDocker();

// The real Host Services helper, talking to a made-up systemd (ADR-0019).
const bus = new FakeSystemBus();
function seedHostServices() {
  bus.units.clear();
  bus.add('cron.service', { description: 'Scheduled jobs' });
  bus.add('ssh.service', { description: 'OpenSSH server' });
  bus.add('print.service', { description: 'Printing <b>server</b>' });
  bus.add('print.socket', { relations: { Triggers: ['print.service'] } });
  bus.add('print-web.service', {
    description: 'Printing web page',
    relations: { Requires: ['print.service'] },
  });
  bus.add('zfs-check.service', {
    description: 'Disc check',
    activeState: 'failed',
    subState: 'failed',
    service: {
      NRestarts: { signature: 'u', value: 5 },
      Result: { signature: 's', value: 'exit-code' },
      ExecMainCode: { signature: 'i', value: 1 },
      ExecMainStatus: { signature: 'i', value: 3 },
    },
  });
}
seedHostServices();
bus.jobMs = 150;
if (config.hostServicesSocket) {
  const quiet = { info: () => undefined, warn: () => undefined };
  const busPath = `${config.hostServicesSocket}.bus`;
  await bus.listen(busPath);
  const helper = new HostServicesHelper({
    busPath,
    protectedServices: new ProtectedServices(),
    log: quiet,
  });
  await listen(createHelperServer(helper, quiet), config.hostServicesSocket);
}

// The real temp files helper on made-up folders beside its socket (ADR-0020), with its clock
// eight days on, as a file's ctime cannot be set back.
const tempRoot = `${config.tempFilesSocket}.d`;
async function seedTempFiles() {
  await rm(tempRoot, { recursive: true, force: true });
  await mkdir(path.join(tempRoot, 'tmp/build-x7f/cache'), { recursive: true });
  await mkdir(path.join(tempRoot, 'var/tmp'), { recursive: true });
  await mkdir(path.join(tempRoot, 'tmp/systemd-private-e2e'));
  await writeFile(path.join(tempRoot, 'tmp/build-x7f/cache/out.bin'), Buffer.alloc(2_000_000, 7));
  await writeFile(path.join(tempRoot, 'var/tmp/export.csv'), Buffer.alloc(300_000, 7));
}
if (config.tempFilesSocket) {
  const quiet = { info: () => undefined, warn: () => undefined };
  await seedTempFiles();
  const files = new TempFilesHelper({
    mountedAt: (folder) => path.join(tempRoot, folder),
    log: quiet,
    now: () => Date.now() + 8 * 86_400_000,
  });
  const server = createLineServer(
    parseTempRequest,
    (request) =>
      request.op === 'report'
        ? files.report(request.keep)
        : files.purge(request.olderThanDays, request.keep),
    quiet,
  );
  await listen(server, config.tempFilesSocket);
}

const app = await buildApp({
  config,
  docker,
  hostRoot: new FixtureHostRoot(config.hostRoot),
  // Use statfs's block size as is, so the overrides above are taken literally.
  blockUnitProbe: async (_path, _blocks, bsize) => bsize,
  // Alerts are "sent" without an email server; Settings behaves as if one were set up.
  sendAlert: async () => ({ ok: true }),
  heartbeatMs: Number(process.env.LOOKOUT_E2E_HEARTBEAT_MS ?? 1000),
  dockerRetryMs: 250,
  // The fake https Hosted Site's self-signed certificate is trusted, as a real CA's would be.
  siteCa: [secureCert.cert],
  statsFlushMs: 250,
  // The first scan of the largest folders starts straight away, not after 30 s.
  folderScanDelayMs: 500,
  // Its made-up folders are small: keep every one for the Disc folders page.
  folderTreeMinBytes: 1,
  // Site Stats read the access log and write their totals quickly, and measure sizes soon.
  siteStatsPollMs: 250,
  siteStatsWriteMs: 250,
  measureDelayMs: 1000,
  // Tests put temporary files back themselves, so each read is a new one.
  tempReportCacheMs: 0,
  logger: { level: 'error' },
});

const e2e = { config: { public: true } };
app.post<{ Body: { available: boolean } }>('/__e2e/docker/available', e2e, async (request) => {
  docker.available = request.body.available;
  return { available: docker.available };
});
app.post('/__e2e/docker/reset', e2e, async () => {
  // Restoring the fixtures as a daemon restart: open streams end and the list is re-read.
  docker.available = false;
  seedDocker();
  docker.available = true;
  await Promise.all([sites.http.setMode('ok'), sites.https.setMode('ok')]);
  return { ok: true };
});
app.post<{ Body: { container: Partial<InspectedContainer> & { id: string }; action: string } }>(
  '/__e2e/docker/upsert',
  e2e,
  async (request) => {
    docker.upsert(makeContainer(request.body.container), request.body.action);
    return { ok: true };
  },
);
app.post<{ Body: { id: string; lines: LogLine[] } }>('/__e2e/docker/logs', e2e, async (request) => {
  for (const line of request.body.lines) docker.appendLog(request.body.id, line);
  return { ok: true };
});
app.post<{ Body: { ms: number } }>('/__e2e/docker/action-delay', e2e, async (request) => {
  docker.actionDelayMs = request.body.ms;
  return { ok: true };
});
app.post<{ Body: { message: string } }>('/__e2e/docker/fail-next', e2e, async (request) => {
  docker.failNextAction(request.body.message);
  return { ok: true };
});
app.get('/__e2e/docker/actions', e2e, async () => ({ actions: docker.actions }));
app.get<{ Params: { kind: 'events' | 'logs' | 'stats' } }>(
  '/__e2e/docker/open/:kind',
  e2e,
  async (request) => ({ open: docker.openStreams(request.params.kind) }),
);

app.post('/__e2e/host-services/reset', e2e, async () => {
  seedHostServices();
  return { ok: true };
});

app.post('/__e2e/temp-files/reset', e2e, async () => {
  await seedTempFiles();
  return { ok: true };
});

app.post<{ Params: { site: string }; Body: { mode: FakeSiteMode } }>(
  '/__e2e/sites/:site',
  e2e,
  async (request, reply) => {
    const name = request.params.site;
    if ((name !== 'http' && name !== 'https') || !FAKE_SITE_MODES.includes(request.body.mode)) {
      return reply.code(400).send();
    }
    const site = sites[name];
    await site.setMode(request.body.mode);
    return { mode: site.mode };
  },
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(
    signal,
    () =>
      void Promise.all([app.close(), sites.http.stop(), sites.https.stop()]).then(() =>
        process.exit(0),
      ),
  );
}

await app.listen({ host: config.bindAddress, port: config.port });
