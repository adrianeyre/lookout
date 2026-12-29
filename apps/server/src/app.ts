import { existsSync } from 'node:fs';
import { once } from 'node:events';
import type { ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import {
  ALERTS_PATH,
  ALERTS_TEST_PATH,
  ALERT_KINDS,
  CONTAINER_STATS_STREAM_PATH,
  DEFAULT_LOG_TAIL,
  FOLDER_DETAIL_PATH,
  FOLDER_SCAN_PATH,
  HOST_SERVICES_PATH,
  IMAGES_PATH,
  IMAGE_ID_HEX,
  MEMORY_DETAIL_PATH,
  LIVE_STREAM_PATH,
  LOG_TAIL_OPTIONS,
  SITE_ID,
  SOFTWARE_PATH,
  STATS_MEASURE_PATH,
  STATS_PATH,
  TEMP_AGES,
  TEMP_FILES_PATH,
  TEMP_PURGE_PATH,
  VOLUMES_PATH,
  VOLUME_NAME,
  actionRefusal,
  isEmailAddress,
  MAX_EMAIL_LENGTH,
  isSiteLogFilter,
  isStatsRange,
  isContainerAction,
  isHostServiceAction,
  isHostServiceName,
  isSecretField,
  isSelf,
  type AlertSettings,
  type AlertsInfo,
  type ApiError,
  type ContainerAction,
  type ContainerActionResult,
  type ContainerDetail,
  type ContainersSnapshot,
  type ContainerStatsEvents,
  type DockerStatus,
  type EnvValue,
  type FolderScan,
  type HostServiceActionResult,
  type HostServiceDetail,
  type HostServicesSnapshot,
  type MemoryDetail,
  type HostedSite,
  type LiveEvents,
  type LogLine,
  type LogStreamEvents,
  type PasswordChange,
  MIN_PASSWORD_LENGTH,
  type SecretValue,
  type SessionInfo,
  type SiteLog,
  type SiteStats,
  type SoftwareSnapshot,
  type SitesSnapshot,
  type StatsOverview,
  type TempFilesSnapshot,
  type TempPurgeRequest,
  type TempPurgeResult,
  type ImagesSnapshot,
  type VolumesSnapshot,
} from '@lookout/shared';
import { isIP } from 'node:net';
import { alertMailer, type SendAlert } from './alerts/mailer.ts';
import { readAll } from './alerts/readings.ts';
import { AlertService } from './alerts/service.ts';
import { isAllowedOrigin } from './auth/origin.ts';
import { hashPassword, verifyPassword } from './auth/password.ts';
import { PasswordStore } from './auth/password-store.ts';
import { LoginRateLimiter } from './auth/rate-limit.ts';
import {
  SESSION_COOKIE,
  SessionStore,
  clearSessionCookieHeader,
  parseCookies,
  sessionCookieHeader,
  type Session,
} from './auth/session.ts';
import type { Config } from './config.ts';
import type { DockerClient } from './docker/client.ts';
import { EngineError, isOversized } from './docker/engine.ts';
import { detailOf, type InspectedContainer } from './docker/parse.ts';
import { publicSnapshot, secretValue } from './docker/secrets.ts';
import { StatsHub } from './docker/stats.ts';
import { ContainerStore } from './docker/store.ts';
import { ImageService } from './docker/images.ts';
import { VolumeService } from './docker/volumes.ts';
import { HostRoot } from './host-root.ts';
import { SocketHelperClient, type HelperClient } from './host-services/helper-client.ts';
import { HostServices, type HostServiceOutcome } from './host-services/service.ts';
import { FolderScanner } from './folders/scan.ts';
import { MemoryDetailReader } from './metrics/processes.ts';
import type { BlockUnitProbe } from './metrics/block-size.ts';
import { DiskReader } from './metrics/disks.ts';
import { HostSampler } from './sampler.ts';
import type { SiteChecker } from './sites/check.ts';
import { SiteMonitor } from './sites/monitor.ts';
import { SoftwareService } from './software/service.ts';
import { StatsService } from './stats/service.ts';
import { loadStaticFiles } from './static.ts';
import {
  SocketTempHelperClient,
  TempFiles,
  type TempHelperClient,
  type TempPurgeOutcome,
} from './temp-files/service.ts';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Reachable without a session: the login page and endpoint, liveness, static assets. */
    public?: boolean;
    /** An HTML page: without a session it redirects to /login instead of returning 401. */
    page?: boolean;
  }
  interface FastifyRequest {
    session: Session | null;
  }
  interface FastifyInstance {
    /** Every route registered on the app, so tests can check each one is protected. */
    registeredRoutes: { method: string; url: string; public: boolean; page: boolean }[];
  }
}

export interface AppOptions {
  config: Config;
  docker: DockerClient;
  /** Directory of the built SPA. Defaults to apps/web/dist; skipped if it does not exist. */
  webDistDir?: string;
  /** How often SSE streams send a heartbeat and recheck their session. */
  heartbeatMs?: number;
  logger?: boolean | { level: string; stream?: NodeJS.WritableStream };
  /** Whether to start sampling Host Metrics. Off in unit tests that do not need it. */
  startSampler?: boolean;
  now?: () => number;
  /** Reads the Host's files. Defaults to one rooted at config.hostRoot. */
  hostRoot?: HostRoot;
  blockUnitProbe?: BlockUnitProbe;
  /** How long to wait before retrying an unreachable Docker. */
  dockerRetryMs?: number;
  /** How often Container stats are sent to the browser. */
  statsFlushMs?: number;
  /** How long a log stream gathers lines before sending them as one event. */
  logFlushMs?: number;
  /** Checks one Hosted Site; replaced in unit tests. */
  siteChecker?: SiteChecker;
  /** Extra certificate authorities Hosted Site checks trust (Playwright only). */
  siteCa?: string[];
  /** Whether to start checking Hosted Sites. Off in unit tests that do not need it. */
  startSiteMonitor?: boolean;
  /** Set false in tests that start scans themselves. */
  startFolderScanner?: boolean;
  /** How long after startup the first folder scan starts (default 30 s). */
  folderScanDelayMs?: number;
  /** The smallest folder the scan keeps for the Disc folders page (FOLDER_TREE_MIN_BYTES). */
  folderTreeMinBytes?: number;
  /** Where the password is kept. Defaults to one opened from config (tests replace it). */
  passwordStore?: PasswordStore;
  /** Whether to start Site Stats (reading access logs, measuring sizes). Off in most unit tests. */
  startSiteStats?: boolean;
  /** How often Site Stats write their open totals, and read the access logs. */
  siteStatsWriteMs?: number;
  siteStatsPollMs?: number;
  /** How long after start the first size measurement runs, when today has none (default 60 s). */
  measureDelayMs?: number;
  /** Sends an Alert; replaced in unit tests. Defaults to config.email's server, if any. */
  sendAlert?: SendAlert;
  /** How often Alerts look for problems (default 30 s). */
  alertCheckMs?: number;
  /** The Host Services helper; replaced in unit tests. Defaults to config.hostServicesSocket's. */
  hostServicesHelper?: HelperClient;
  /** The temp files helper; replaced in unit tests. Defaults to config.tempFilesSocket's. */
  tempFilesHelper?: TempHelperClient;
  /** How long a report of temporary files is kept (TEMP_REPORT_CACHE_MS). */
  tempReportCacheMs?: number;
}

/** Most log lines sent in one event; a busier log is sent in several. */
const LOG_BATCH_LINES = 200;

/** Container IDs and names: Docker allows [a-zA-Z0-9][a-zA-Z0-9_.-]* for names. */
const CONTAINER_REF = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

/** Everything the SPA needs, and nothing else: no inline script, no other origin, no frames. */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** What a failed Container Action answers when Docker itself said nothing (#92). */
export const DOCKER_ACTION_FAILED = 'Docker could not complete the action';

/**
 * Docker's own message from a failed Engine API call, for the UI to show (FR-27). Only an
 * EngineError carrying Docker's JSON error body counts: Node's connection errors, a socket
 * proxy's plain-text refusal and anything else get the fixed text, so no internal address or
 * component name reaches the browser (#92).
 */
export function dockerErrorMessage(error: unknown): string {
  if (error instanceof EngineError) {
    const message = error.json?.message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return DOCKER_ACTION_FAILED;
}

/** What each way a Host Service Action can fail answers with. */
const HOST_SERVICE_STATUS: Record<Exclude<HostServiceOutcome['result'], 'done'>, number> = {
  off: 409,
  unknown: 404,
  protected: 403,
  busy: 409,
  state: 409,
  failed: 502,
  'bad-request': 502,
  timeout: 504,
  unreachable: 503,
  unavailable: 503,
};

/** What each way a purge of temporary files can fail answers with. */
const TEMP_PURGE_STATUS: Record<Exclude<TempPurgeOutcome['result'], 'done'>, number> = {
  off: 409,
  busy: 409,
  failed: 502,
  'bad-request': 502,
  docker: 503,
  unreachable: 503,
};

/** The security headers on every response, streams included (v1 security review, #88). */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy': CONTENT_SECURITY_POLICY,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

/**
 * Whether Lookout answers to this Host header (#87): an IP address (which DNS rebinding cannot
 * forge, since a rebound page's Host is the attacker's name), localhost, or a name the operator
 * listed in LOOKOUT_HOSTNAMES. Anything else is refused before any route.
 */
export function isAllowedHost(host: string | undefined, hostnames: readonly string[]): boolean {
  // A Host is a name or address and an optional port: nothing that URL parsing would
  // reinterpret, such as user info (evil.example@lookout.test).
  if (!host || /[@/\\?#\s]/.test(host)) return false;
  let hostname: string;
  try {
    // new URL() lower-cases the name and checks any port is a number.
    hostname = new URL(`http://${host}`).hostname;
  } catch {
    return false;
  }
  const bare = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (isIP(bare) !== 0) return true;
  return bare === 'localhost' || hostnames.includes(bare);
}

/**
 * Whether the browser reached Lookout over HTTPS: directly, or through a reverse proxy that
 * says so in X-Forwarded-Proto (#86). The header is only ever used to add Secure to the
 * cookie, which can only make it stricter: a browser on plain HTTP ignores a Secure cookie,
 * so a forged header only breaks the forger's own sign-in.
 */
export function cameOverHttps(request: Pick<FastifyRequest, 'protocol' | 'headers'>): boolean {
  if (request.protocol === 'https') return true;
  const forwarded = request.headers['x-forwarded-proto'];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0];
  return first?.trim().toLowerCase() === 'https';
}

/** Open event streams one session may hold at once (#118, X1b). */
export const MAX_STREAMS_PER_SESSION = 8;
/** Open event streams Lookout holds at once, from every session together (#118, X1b). */
export const MAX_STREAMS = 32;
/** What a refused stream is told to wait before trying again. */
const STREAM_RETRY_AFTER_SECONDS = 5;
/** Bytes a stream may hold for a browser that is not reading, then it is closed (#119, X1b). */
export const MAX_STREAM_BACKLOG_BYTES = 1024 * 1024;

interface EventStream<Events> {
  send<E extends keyof Events & string>(event: E, data: Events[E]): boolean;
  /** Aborted when the browser goes away, the session ends, or the server shuts down. */
  signal: AbortSignal;
  raw: ServerResponse;
  close(): void;
}

export const DEFAULT_WEB_DIST = fileURLToPath(new URL('../../web/dist/', import.meta.url));

/** Page routes served by the SPA. */
const PAGES = [
  '/',
  '/folders',
  '/memory',
  '/containers',
  '/containers/:id',
  '/websites',
  '/websites/:id',
  '/services',
  '/services/:name',
  '/software',
  '/settings',
];

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { config, docker } = options;
  const now = options.now ?? Date.now;
  const heartbeatMs = options.heartbeatMs ?? 15_000;

  const app = Fastify({
    logger:
      options.logger === undefined || options.logger === false
        ? false
        : {
            ...(typeof options.logger === 'object' ? options.logger : {}),
            // Belt and braces: request logs never include bodies, but cookies and
            // authorization headers must never be logged either.
            redact: [
              'req.headers.cookie',
              'req.headers.authorization',
              'res.headers["set-cookie"]',
            ],
          },
    trustProxy: false,
    bodyLimit: 16 * 1024,
    routerOptions: {
      // Above anything Node accepts in a request line (16 KiB of headers), so a long path
      // parameter reaches the route's own checks and their closed-set answers rather than
      // Fastify's 414, which echoes the path before the session hook (#93).
      maxParamLength: 32 * 1024,
    },
    // A URL Fastify cannot route (a bad escape such as %zz, or an over-long parameter) gets a
    // closed-set answer that gives nothing away, with the same headers as any other (#93).
    frameworkErrors: (_error, request, reply) => {
      const signedIn = sessions.verify(parseCookies(request.headers.cookie).get(SESSION_COOKIE));
      const [status, body]: [number, ApiError] = signedIn
        ? [404, { error: 'Not found' }]
        : [401, { error: 'Not signed in' }];
      const text = JSON.stringify(body);
      reply.raw.writeHead(status, {
        ...SECURITY_HEADERS,
        'cache-control': 'no-store',
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(text),
      });
      reply.raw.end(text);
    },
  });

  const routes: FastifyInstance['registeredRoutes'] = [];
  app.decorate('registeredRoutes', routes);
  app.addHook('onRoute', (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) {
      if (method === 'HEAD') continue;
      routes.push({
        method,
        url: route.url,
        public: route.config?.public === true,
        page: route.config?.page === true,
      });
    }
  });

  const passwords =
    options.passwordStore ??
    (await PasswordStore.open(config.passwordHash, config.dataDir ?? null, app.log));
  // The password hash is part of the signing key, so a new password means a new store, and
  // every session from before it ends (#80).
  const sessionsFor = (passwordHash: string) =>
    new SessionStore(config.sessionSecret, config.sessionIdleMs, now, {
      passwordHash,
      maxLifetimeMs: config.sessionMaxMs,
    });
  let sessions = sessionsFor(passwords.hash);
  // Figures from the pen-testing PRD's limits pre-condition: 5 failures per 15 minutes per
  // address (IPv6 by /64), at most 10,000 addresses held and 4 password checks at once.
  const limiter = new LoginRateLimiter(5, 15 * 60_000, now, {
    maxKeys: 10_000,
    maxConcurrent: 4,
  });
  const hostRoot = options.hostRoot ?? new HostRoot(config.hostRoot);
  const sampler = new HostSampler(hostRoot, {
    intervalMs: config.sampleIntervalMs,
    liveWindowMinutes: config.liveWindowMinutes,
    log: app.log,
    ...(options.blockUnitProbe ? { blockUnitProbe: options.blockUnitProbe } : {}),
  });
  const store = new ContainerStore(docker, {
    log: app.log,
    ...(options.dockerRetryMs !== undefined ? { retryMs: options.dockerRetryMs } : {}),
  });
  const statsHub = new StatsHub(docker, store, options.statsFlushMs);
  const siteMonitor = new SiteMonitor({
    urls: config.sites,
    intervalMs: config.siteCheckIntervalMs,
    timeoutMs: config.siteTimeoutMs,
    slowMs: config.siteSlowMs,
    tls: { warnDays: config.tlsWarnDays, criticalDays: config.tlsCriticalDays },
    liveWindowMs: config.liveWindowMinutes * 60_000,
    log: app.log,
    now,
    ...(options.siteChecker ? { checker: options.siteChecker } : {}),
    ...(options.siteCa ? { ca: options.siteCa } : {}),
  });
  // The Host's largest folders: each real filesystem Disk space lists, walked now and then.
  const diskReader = new DiskReader(hostRoot, options.blockUnitProbe);
  const folderScanner = new FolderScanner({
    hostRoot,
    disks: () => diskReader.read(),
    intervalHours: config.folderScanHours,
    ...(options.folderScanDelayMs !== undefined ? { firstDelayMs: options.folderScanDelayMs } : {}),
    ...(options.folderTreeMinBytes !== undefined
      ? { treeMinBytes: options.folderTreeMinBytes }
      : {}),
    now,
    log: app.log,
  });
  const memoryDetail = new MemoryDetailReader(
    hostRoot,
    (id) => store.snapshot.containers.find((c) => c.id === id)?.name ?? null,
    now,
  );
  // Container Hosted Sites follow the Container list, which follows Docker events.
  store.subscribe((snapshot) => siteMonitor.updateContainers(snapshot));
  // Notable software on the Host (#35): read from its files when asked, kept for an hour.
  const software = new SoftwareService({
    hostRoot,
    nvmDir: config.nvmDir,
    packages: config.softwarePackages,
    dirs: config.softwareDirs,
    now,
  });
  // The programs systemd runs on the Host (PRD §15): read when the Services page asks.
  const helper =
    options.hostServicesHelper ??
    (config.hostServicesSocket ? new SocketHelperClient(config.hostServicesSocket) : null);
  const hostServices = await HostServices.open({
    hostRoot,
    helper,
    dataDir: config.dataDir,
    log: app.log,
    now,
  });
  // The Host's temporary files (ADR-0020): read and purged by a helper of their own.
  const tempFiles = new TempFiles({
    helper:
      options.tempFilesHelper ??
      (config.tempFilesSocket ? new SocketTempHelperClient(config.tempFilesSocket) : null),
    docker,
    log: app.log,
    now,
    ...(options.tempReportCacheMs !== undefined ? { cacheMs: options.tempReportCacheMs } : {}),
  });
  const volumes = new VolumeService(docker, app.log, now);
  const images = new ImageService(docker, app.log);
  // Site Stats (ADR-0013, ADR-0014): visitors, uptime and sizes, kept as daily totals.
  const stats = new StatsService({
    config,
    docker,
    hostRoot,
    sites: siteMonitor,
    containers: () => store.snapshot.containers,
    log: app.log,
    now,
    ...(options.siteStatsWriteMs !== undefined ? { writeMs: options.siteStatsWriteMs } : {}),
    ...(options.siteStatsPollMs !== undefined ? { pollMs: options.siteStatsPollMs } : {}),
    ...(options.measureDelayMs !== undefined
      ? { firstMeasureDelayMs: options.measureDelayMs }
      : {}),
  });
  // Alerts (ADR-0018): emails about problems that last, for what Settings turned on.
  const thresholds = { warnPercent: config.warnPercent, criticalPercent: config.criticalPercent };
  const alerts = await AlertService.open({
    dataDir: config.dataDir,
    send: options.sendAlert ?? (config.email ? alertMailer(config.email) : null),
    read: () =>
      readAll({
        now: now(),
        thresholds,
        sample: sampler.latest,
        points: sampler.window.points(),
        containers: store.snapshot,
        sites: siteMonitor.snapshot,
      }),
    hostName: () => sampler.latest?.overview.hostname ?? 'Host',
    dashboardUrl: config.publicUrl,
    log: app.log,
    now,
    ...(options.alertCheckMs !== undefined ? { checkMs: options.alertCheckMs } : {}),
  });
  const logFlushMs = options.logFlushMs ?? 50;
  const settings: LiveEvents['settings'] = {
    thresholds,
    sampleIntervalMs: config.sampleIntervalMs,
    liveWindowMinutes: config.liveWindowMinutes,
  };
  const isSecure = (request: FastifyRequest) => config.secureCookie || cameOverHttps(request);

  app.decorateRequest('session', null);

  // DNS rebinding: answer only on Lookout's own names, before anything else (#87).
  app.addHook('onRequest', async (request, reply) => {
    if (!isAllowedHost(request.headers.host, config.hostnames)) {
      request.log.warn({ host: request.headers.host }, 'Request for another host refused');
      return reply
        .code(421)
        .send({ error: 'Lookout does not answer to this host name' } satisfies ApiError);
    }
  });

  // CSRF: state-changing requests must come from this origin (FR-34).
  app.addHook('onRequest', async (request, reply) => {
    if (!isAllowedOrigin(request.method, request.headers.origin, request.headers.host)) {
      return reply.code(403).send({ error: 'Cross-origin request refused' } satisfies ApiError);
    }
  });

  // Every route needs a session unless it is explicitly public (FR-29).
  app.addHook('onRequest', async (request, reply) => {
    const session = sessions.verify(parseCookies(request.headers.cookie).get(SESSION_COOKIE));
    request.session = session;
    const routeConfig = request.routeOptions.config;
    if (routeConfig.public) return;
    if (!session) {
      if (routeConfig.page) return reply.redirect('/login', 302);
      return reply.code(401).send({ error: 'Not signed in' } satisfies ApiError);
    }
    const refreshed = sessions.refresh(session);
    if (refreshed) {
      reply.header(
        'set-cookie',
        sessionCookieHeader(refreshed, {
          secure: isSecure(request),
          maxAgeSeconds: sessions.maxAgeSeconds(session),
        }),
      );
    }
  });

  // Security headers on every response (v1 security review). The SPA loads only its own
  // script and stylesheet; Vite inlines small images as data: URIs.
  app.addHook('onSend', async (_request, reply) => {
    reply.headers(SECURITY_HEADERS);
    // Nothing is kept in a browser cache unless its route says so: the SPA's hashed assets
    // and its index page set their own. This does not depend on how the path was spelled,
    // so /%61pi/containers is no-store like /api/containers (#90).
    if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
  });

  app.get('/healthz', { config: { public: true } }, async () => ({ status: 'ok' }));

  app.post<{ Body: unknown }>(
    '/api/login',
    {
      config: { public: true },
      schema: {
        body: {
          type: 'object',
          required: ['password'],
          additionalProperties: false,
          properties: { password: { type: 'string', minLength: 1, maxLength: 1024 } },
        },
      },
    },
    async (request, reply) => {
      const ip = request.ip;
      // A check is reserved before it runs, so parallel guesses count against the limit as
      // they start, and only a few 19 MiB Argon2id checks run at once (#81).
      const attempt = limiter.begin(ip);
      if ('retryAfterSeconds' in attempt) {
        return reply
          .code(429)
          .header('retry-after', String(attempt.retryAfterSeconds))
          .send({ error: 'Too many failed attempts. Try again later.' } satisfies ApiError);
      }
      const { password } = request.body as { password: string };
      let correct = false;
      try {
        correct = await verifyPassword(password, passwords.hash);
      } finally {
        attempt.finish(correct);
      }
      if (!correct) {
        request.log.warn({ ip }, 'Failed login');
        return reply.code(401).send({ error: 'Incorrect password' } satisfies ApiError);
      }
      const { cookie, session } = sessions.create();
      return reply
        .header(
          'set-cookie',
          sessionCookieHeader(cookie, {
            secure: isSecure(request),
            maxAgeSeconds: sessions.maxAgeSeconds(session),
          }),
        )
        .code(204)
        .send();
    },
  );

  app.post('/api/logout', async (request, reply) => {
    if (request.session) sessions.revoke(request.session);
    return reply
      .header('set-cookie', clearSessionCookieHeader(isSecure(request)))
      .code(204)
      .send();
  });

  app.get('/api/session', async (): Promise<SessionInfo> => ({
    authenticated: true,
    passwordChangeable: passwords.changeable,
  }));

  // Change the password from Settings. The current password is checked like a sign-in, under
  // the same per-address limit, so a session left open is not enough to change it.
  app.post<{ Body: unknown }>(
    '/api/password',
    {
      schema: {
        body: {
          type: 'object',
          required: ['currentPassword', 'newPassword'],
          additionalProperties: false,
          properties: {
            currentPassword: { type: 'string', minLength: 1, maxLength: 1024 },
            newPassword: { type: 'string', minLength: 1, maxLength: 1024 },
          },
        },
      },
    },
    async (request, reply) => {
      if (!passwords.changeable) {
        return reply.code(409).send({
          error:
            'Set LOOKOUT_DATA_DIR (and give it a volume) to change the password here, or put a new LOOKOUT_PASSWORD_HASH in .env.',
        } satisfies ApiError);
      }
      const { currentPassword, newPassword } = request.body as PasswordChange;
      if (newPassword.length < MIN_PASSWORD_LENGTH) {
        return reply.code(400).send({
          error: `Use a new password of at least ${MIN_PASSWORD_LENGTH} characters.`,
        } satisfies ApiError);
      }
      const ip = request.ip;
      const attempt = limiter.begin(ip);
      if ('retryAfterSeconds' in attempt) {
        return reply
          .code(429)
          .header('retry-after', String(attempt.retryAfterSeconds))
          .send({ error: 'Too many failed attempts. Try again later.' } satisfies ApiError);
      }
      let correct = false;
      try {
        correct = await verifyPassword(currentPassword, passwords.hash);
      } finally {
        attempt.finish(correct);
      }
      if (!correct) {
        request.log.warn({ ip }, 'Failed password change');
        // 403, not 401: the session is still good, only the current password was wrong.
        return reply
          .code(403)
          .send({ error: 'The current password is incorrect' } satisfies ApiError);
      }
      try {
        await passwords.change(await hashPassword(newPassword));
      } catch (error) {
        request.log.error({ err: error }, 'Could not save the new password');
        return reply
          .code(500)
          .send({ error: 'The new password could not be saved' } satisfies ApiError);
      }
      request.log.info({ ip }, 'Password changed; every other session has ended');
      // Every session ends with the old password, but whoever changed it stays signed in.
      sessions = sessionsFor(passwords.hash);
      const { cookie, session } = sessions.create();
      return reply
        .header(
          'set-cookie',
          sessionCookieHeader(cookie, {
            secure: isSecure(request),
            maxAgeSeconds: sessions.maxAgeSeconds(session),
          }),
        )
        .code(204)
        .send();
    },
  );

  // Alerts, chosen in Settings (ADR-0018). The email server and its key are operator config: the
  // browser learns only whether they are set.
  app.get(ALERTS_PATH, async (): Promise<AlertsInfo> => alerts.info);

  app.post<{ Body: unknown }>(
    ALERTS_PATH,
    {
      schema: {
        body: {
          type: 'object',
          required: ['email', 'kinds'],
          additionalProperties: false,
          properties: {
            email: { type: 'string', maxLength: MAX_EMAIL_LENGTH },
            kinds: {
              type: 'object',
              required: [...ALERT_KINDS],
              additionalProperties: false,
              properties: Object.fromEntries(
                ALERT_KINDS.map((kind) => [kind, { type: 'boolean' }]),
              ),
            },
          },
        },
      },
    },
    async (request, reply) => {
      const settings = request.body as AlertSettings;
      if (!alerts.info.saveable) {
        return reply.code(409).send({
          error: 'Set LOOKOUT_DATA_DIR (and give it a volume) to choose Alerts here.',
        } satisfies ApiError);
      }
      if (settings.email !== '' && !isEmailAddress(settings.email)) {
        return reply
          .code(400)
          .send({ error: 'Enter one email address, such as you@example.com' } satisfies ApiError);
      }
      try {
        await alerts.save(settings);
      } catch (error) {
        request.log.error({ err: error }, 'Could not save the Alert settings');
        return reply
          .code(500)
          .send({ error: 'The Alert settings could not be saved' } satisfies ApiError);
      }
      request.log.info({ on: settings.email !== '' }, 'Alert settings changed');
      return alerts.info satisfies AlertsInfo;
    },
  );

  // "Send a test email". It takes nothing: it goes to the saved address only, now and then.
  app.post(ALERTS_TEST_PATH, async (_request, reply) => {
    const outcome = await alerts.sendTest();
    switch (outcome.result) {
      case 'no-address':
        return reply
          .code(409)
          .send({ error: 'Set up the email server and save an address first' } satisfies ApiError);
      case 'limited':
        return reply
          .code(429)
          .header('retry-after', String(Math.ceil(outcome.retryAfterMs / 1000)))
          .send({ error: 'A test email was sent moments ago' } satisfies ApiError);
      case 'failed':
        return reply.code(502).send({ error: outcome.error } satisfies ApiError);
      case 'sent':
        return alerts.info satisfies AlertsInfo;
    }
  });

  app.get('/api/docker/status', async (): Promise<DockerStatus> => ({
    available: await docker.ping(),
  }));

  // Open SSE streams never finish on their own, so shutdown ends them explicitly.
  const liveStreams = new Set<ServerResponse>();
  app.addHook('preClose', async () => {
    for (const stream of liveStreams) stream.end();
  });

  // Open streams per session, and in all (#118): each holds a connection, and a log stream a
  // Docker follow request too.
  const streamsBySession = new Map<string, number>();
  let openStreams = 0;

  /**
   * Takes over the response as a Server-Sent Events stream (ADR-0006), or answers 429 and
   * returns null when the session, or Lookout, already has as many open as it may (#118).
   */
  function openEventStream<Events>(
    request: FastifyRequest,
    reply: FastifyReply,
  ): EventStream<Events> | null {
    const sid = request.session?.sid ?? '';
    const mine = streamsBySession.get(sid) ?? 0;
    if (mine >= MAX_STREAMS_PER_SESSION || openStreams >= MAX_STREAMS) {
      request.log.warn({ session: mine, open: openStreams }, 'Stream refused: too many open');
      void reply
        .code(429)
        .header('retry-after', String(STREAM_RETRY_AFTER_SECONDS))
        .send({ error: 'Too many open streams' } satisfies ApiError);
      return null;
    }
    streamsBySession.set(sid, mine + 1);
    openStreams += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      openStreams -= 1;
      const left = (streamsBySession.get(sid) ?? 1) - 1;
      if (left > 0) streamsBySession.set(sid, left);
      else streamsBySession.delete(sid);
    };

    reply.hijack();
    const raw = reply.raw;
    liveStreams.add(raw);
    // A hijacked reply skips onSend, so the stream sets the security headers itself (#88).
    raw.writeHead(200, {
      ...(reply.getHeaders() as Record<string, string>),
      ...SECURITY_HEADERS,
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    raw.write(`retry: 2000\n\n`);

    const controller = new AbortController();
    const cookie = parseCookies(request.headers.cookie).get(SESSION_COOKIE);
    const heartbeat = setInterval(() => {
      // Close the stream once its session is revoked or idle-expired; the browser then
      // reconnects, gets 401, and returns to the login page.
      if (!sessions.verify(cookie)) {
        raw.end();
        return;
      }
      raw.write(`: heartbeat\n\n`);
    }, heartbeatMs);

    const cleanup = () => {
      clearInterval(heartbeat);
      liveStreams.delete(raw);
      release();
      controller.abort();
    };
    raw.on('close', cleanup);
    raw.on('finish', cleanup);

    // A browser that stops reading must not make Lookout hold every event for it (#119). What
    // a route sends as it opens (the Live Window, the Container list) is allowed on top; from
    // the next tick on, a backlog past MAX_STREAM_BACKLOG_BYTES ends the stream, and the
    // browser's EventSource reconnects once it reads again.
    let allowance = Number.POSITIVE_INFINITY;
    setImmediate(() => {
      allowance = raw.writableLength + MAX_STREAM_BACKLOG_BYTES;
    });

    const stream: EventStream<Events> = {
      send(event, data) {
        if (raw.writableEnded || raw.destroyed) return true;
        if (raw.writableLength > allowance) {
          request.log.warn(
            { backlog: raw.writableLength },
            'Stream closed: the browser is not reading it',
          );
          raw.destroy();
          return true;
        }
        return raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      },
      signal: controller.signal,
      raw,
      close: () => raw.end(),
    };
    return stream;
  }

  app.get(LIVE_STREAM_PATH, async (request, reply) => {
    const stream = openEventStream<LiveEvents>(request, reply);
    if (!stream) return reply;
    stream.send('settings', settings);
    // A newly connected browser gets the Live Window so far, then live samples (FR-13).
    stream.send('window', sampler.window.snapshot());
    if (sampler.latest) stream.send('host', sampler.latest);
    stream.send('containers', publicSnapshot(store.snapshot));
    stream.send('sites', siteMonitor.snapshot);
    const unsubscribeSites = siteMonitor.subscribe((snapshot) => stream.send('sites', snapshot));
    stream.send('folders', folderScanner.snapshot);
    const unsubscribeFolders = folderScanner.subscribe((scan) => stream.send('folders', scan));
    const unsubscribeHost = sampler.subscribe((sample) => stream.send('host', sample));
    const unsubscribeContainers = store.subscribe((snapshot) =>
      stream.send('containers', publicSnapshot(snapshot)),
    );
    stream.signal.addEventListener('abort', () => {
      unsubscribeHost();
      unsubscribeContainers();
      unsubscribeSites();
      unsubscribeFolders();
    });
  });

  // Label values that look like secrets are masked in every list and stream event (#91).
  app.get('/api/containers', async (): Promise<ContainersSnapshot> =>
    publicSnapshot(store.snapshot),
  );

  app.get(CONTAINER_STATS_STREAM_PATH, async (request, reply) => {
    const stream = openEventStream<ContainerStatsEvents>(request, reply);
    if (!stream) return reply;
    const unsubscribe = statsHub.subscribe((stats) => stream.send('stats', stats));
    stream.signal.addEventListener('abort', unsubscribe);
  });

  const dockerUnavailable = (reply: FastifyReply) =>
    reply.code(503).send({ error: 'Docker unavailable' } satisfies ApiError);
  const containerNotFound = (reply: FastifyReply) =>
    reply.code(404).send({ error: 'No such Container' } satisfies ApiError);

  /** Inspects the Container a route names, replying 404 or 503 itself when it cannot. */
  async function findContainer(
    id: string,
    reply: FastifyReply,
  ): Promise<InspectedContainer | null> {
    if (!CONTAINER_REF.test(id)) {
      await containerNotFound(reply);
      return null;
    }
    let container: InspectedContainer | null;
    try {
      container = await docker.inspectContainer(id);
    } catch {
      await dockerUnavailable(reply);
      return null;
    }
    if (!container) await containerNotFound(reply);
    // Listed so the operator sees it, but nothing was read from it to act on (#116).
    else if (isOversized(container)) {
      await reply.code(502).send({
        error: "Docker's answer for this Container is too large to read",
      } satisfies ApiError);
      return null;
    }
    return container;
  }

  app.get<{ Params: { id: string } }>('/api/containers/:id', async (request, reply) => {
    const container = await findContainer(request.params.id, reply);
    if (!container) return reply;
    // Names only: values are revealed one at a time below (FR-20).
    return detailOf(container) satisfies ContainerDetail;
  });

  app.get<{ Params: { id: string; name: string } }>(
    '/api/containers/:id/env/:name',
    async (request, reply) => {
      const container = await findContainer(request.params.id, reply);
      if (!container) return reply;
      // Lookout's own Containers hold its session secret and password hash (#79).
      if (isSelf(container)) return refuseSelfReveal(request, reply, container);
      // Docker uses the last definition of a repeated variable.
      const variable = container.env.findLast((v) => v.name === request.params.name);
      if (!variable) {
        return reply.code(404).send({ error: 'No such environment variable' } satisfies ApiError);
      }
      request.log.info({ container: container.name, variable: variable.name }, 'Revealed env');
      return reply
        .header('cache-control', 'no-store')
        .send({ name: variable.name, value: variable.value } satisfies EnvValue);
    },
  );

  /** A reveal on a lookout.self Container: refused like a Container Action on it (#79). */
  function refuseSelfReveal(
    request: FastifyRequest,
    reply: FastifyReply,
    container: InspectedContainer,
  ) {
    request.log.warn({ container: container.name }, 'Reveal on own Container refused');
    return reply
      .code(403)
      .send({ error: "Lookout never reveals its own Container's secrets" } satisfies ApiError);
  }

  // One masked value from the command, entrypoint, labels or mounts, revealed and logged on
  // its own, like an environment value (#91). Only masked items can be asked for.
  app.get<{ Params: { id: string; field: string; key: string } }>(
    '/api/containers/:id/secrets/:field/:key',
    async (request, reply) => {
      const { field, key } = request.params;
      const noSuchValue = () =>
        reply.code(404).send({ error: 'No such masked value' } satisfies ApiError);
      if (!isSecretField(field) || key.length > 1024) return noSuchValue();
      const container = await findContainer(request.params.id, reply);
      if (!container) return reply;
      if (isSelf(container)) return refuseSelfReveal(request, reply, container);
      const value = secretValue(container, field, key);
      if (value === null) return noSuchValue();
      request.log.info({ container: container.name, field, key }, 'Revealed secret');
      return reply
        .header('cache-control', 'no-store')
        .send({ field, key, value } satisfies SecretValue);
    },
  );

  const runAction: Record<ContainerAction, (id: string) => Promise<void>> = {
    start: (id) => docker.startContainer(id),
    stop: (id) => docker.stopContainer(id),
    restart: (id) => docker.restartContainer(id),
    remove: (id) => docker.removeContainer(id),
  };

  // Container Actions (FR-23 to FR-27). The Origin check and session hooks above already
  // apply; the state and self checks here are the server's own, not just hidden buttons.
  app.post<{ Params: { id: string; action: string }; Body: unknown }>(
    '/api/containers/:id/actions/:action',
    async (request, reply) => {
      const { action } = request.params;
      if (!isContainerAction(action)) {
        return reply.code(404).send({ error: 'No such Container Action' } satisfies ApiError);
      }
      const body = request.body;
      const confirmName =
        typeof body === 'object' && body !== null && 'confirmName' in body
          ? body.confirmName
          : undefined;
      const container = await findContainer(request.params.id, reply);
      if (!container) return reply;

      const refusal = actionRefusal(container, action);
      if (refusal !== null) {
        const self = isSelf(container);
        request.log.warn({ container: container.name, action }, 'Container Action refused');
        return reply.code(self ? 403 : 409).send({ error: refusal } satisfies ApiError);
      }
      // Remove is destructive: the typed name is checked here as well as in the dialog.
      if (action === 'remove' && confirmName !== container.name) {
        return reply
          .code(400)
          .send({ error: "Type the Container's name to confirm removal" } satisfies ApiError);
      }

      request.log.info({ container: container.name, action }, 'Container Action');
      try {
        await runAction[action](container.id);
      } catch (error) {
        const message = dockerErrorMessage(error);
        request.log.warn({ container: container.name, action, error: message }, 'Action failed');
        return reply.code(502).send({ error: message } satisfies ApiError);
      }
      return { action, containerId: container.id } satisfies ContainerActionResult;
    },
  );

  app.get<{ Params: { id: string }; Querystring: { tail?: string } }>(
    '/api/containers/:id/logs',
    async (request, reply) => {
      const tail = Number(request.query.tail ?? DEFAULT_LOG_TAIL);
      if (!(LOG_TAIL_OPTIONS as readonly number[]).includes(tail)) {
        return reply
          .code(400)
          .send({ error: `tail must be one of ${LOG_TAIL_OPTIONS.join(', ')}` } satisfies ApiError);
      }
      const container = await findContainer(request.params.id, reply);
      if (!container) return reply;

      const stream = openEventStream<LogStreamEvents>(request, reply);
      if (!stream) return reply;
      stream.send('reset', { tail });
      void (async () => {
        let batch: LogLine[] = [];
        let timer: NodeJS.Timeout | undefined;
        const flush = () => {
          clearTimeout(timer);
          timer = undefined;
          if (batch.length === 0) return true;
          const lines = batch;
          batch = [];
          return stream.send('lines', lines);
        };
        try {
          // The Docker log request shares the stream's signal, so closing the detail view
          // closes it too (FR-22).
          for await (const line of docker.logs(
            container.id,
            { tail, follow: true },
            stream.signal,
          )) {
            batch.push(line);
            if (batch.length >= LOG_BATCH_LINES) {
              // A fast log waits for the browser rather than buffering without limit.
              if (!flush() && !stream.signal.aborted) {
                await once(stream.raw, 'drain', { signal: stream.signal }).catch(() => undefined);
              }
            } else {
              timer ??= setTimeout(flush, logFlushMs);
            }
          }
          flush();
          stream.send('end', {});
        } catch (error) {
          if (!stream.signal.aborted) request.log.warn({ err: error }, 'Log stream failed');
        } finally {
          clearTimeout(timer);
          stream.close();
        }
      })();
    },
  );

  app.get('/api/sites', async (): Promise<SitesSnapshot> => siteMonitor.snapshot);

  // "Check now" (PRD §14). It takes a Hosted Site ID, never a URL, so it can only reach what
  // operator config already names (ADR-0010). The Origin check above makes it CSRF-safe.
  app.post<{ Params: { id: string } }>('/api/sites/:id/check', async (request, reply) => {
    const unknown = () => reply.code(404).send({ error: 'No such Hosted Site' } satisfies ApiError);
    const { id } = request.params;
    if (!SITE_ID.test(id)) return unknown();
    const outcome = await siteMonitor.checkNow(id);
    if (outcome.result === 'unknown') return unknown();
    if (outcome.result === 'limited') {
      return reply
        .code(429)
        .header('retry-after', String(Math.ceil(outcome.retryAfterMs / 1000)))
        .send({ error: 'This Hosted Site was checked moments ago' } satisfies ApiError);
    }
    return outcome.site satisfies HostedSite;
  });

  // The Software page (#35): the cached list, read again once it is an hour old.
  app.get(SOFTWARE_PATH, async (): Promise<SoftwareSnapshot> => software.get());

  // "Refresh": reads the Host again, skipping the cache. It takes nothing, and only ever reads
  // the files the Software page names. The Origin check above makes it CSRF-safe.
  app.post(`${SOFTWARE_PATH}/refresh`, async (): Promise<SoftwareSnapshot> => software.refresh());

  app.get(HOST_SERVICES_PATH, async (): Promise<HostServicesSnapshot> => hostServices.snapshot());

  // One Host Service's own page. Its name only picks a unit file from systemd's folders, and
  // isHostServiceName allows no slash, so it can reach nothing else.
  app.get<{ Params: { name: string } }>(`${HOST_SERVICES_PATH}/:name`, async (request, reply) => {
    const { name } = request.params;
    const detail = isHostServiceName(name) ? await hostServices.detail(name) : null;
    if (detail === null) {
      return reply.code(404).send({ error: 'No such Host Service' } satisfies ApiError);
    }
    return detail satisfies HostServiceDetail;
  });

  // Host Service Actions (ADR-0019). Lookout itself cannot change a Host Service: it asks the
  // helper, which decides what is protected. The Origin check above makes it CSRF-safe.
  app.post<{ Params: { name: string; action: string } }>(
    `${HOST_SERVICES_PATH}/:name/:action`,
    async (request, reply) => {
      const { name, action } = request.params;
      if (!isHostServiceAction(action)) {
        return reply.code(404).send({ error: 'No such Host Service Action' } satisfies ApiError);
      }
      if (!isHostServiceName(name)) {
        return reply.code(404).send({ error: 'No such Host Service' } satisfies ApiError);
      }
      const outcome = await hostServices.act(action, name);
      const fields = { hostService: name, action, result: outcome.result };
      if (outcome.result !== 'done') {
        request.log.warn({ ...fields, reason: outcome.error }, 'Host Service Action failed');
        return reply
          .code(HOST_SERVICE_STATUS[outcome.result])
          .send({ error: outcome.error } satisfies ApiError);
      }
      request.log.info(fields, 'Host Service Action');
      return {
        action,
        name: outcome.name,
        snapshot: outcome.snapshot,
      } satisfies HostServiceActionResult;
    },
  );

  app.get('/api/folders', async (): Promise<FolderScan> => folderScanner.snapshot);

  // One folder's subfolders, for the Disc folders page. It only looks up what the latest scan
  // kept, by its exact path: nothing on the Host is read, so no path can reach anything.
  app.get<{ Querystring: { path?: string } }>(FOLDER_DETAIL_PATH, async (request, reply) => {
    const folder = request.query.path;
    const notKept = () =>
      reply
        .code(404)
        .send({ error: 'The latest scan has no size for this folder' } satisfies ApiError);
    if (typeof folder !== 'string' || !folder.startsWith('/') || folder.length > 4096) {
      return notKept();
    }
    return folderScanner.folderDetail(folder) ?? notKept();
  });

  app.get(TEMP_FILES_PATH, async (): Promise<TempFilesSnapshot> => tempFiles.snapshot());

  // Purge temporary files (ADR-0020). It takes an age from a fixed list, never a path, and the
  // helper decides what is safe to delete. The Origin check above makes it CSRF-safe.
  app.post<{ Body: unknown }>(
    TEMP_PURGE_PATH,
    {
      schema: {
        body: {
          type: 'object',
          required: ['olderThanDays'],
          additionalProperties: false,
          properties: { olderThanDays: { type: 'integer', enum: [...TEMP_AGES] } },
        },
      },
    },
    async (request, reply) => {
      const { olderThanDays } = request.body as TempPurgeRequest;
      const outcome = await tempFiles.purge(olderThanDays);
      if (outcome.result !== 'done') {
        const fields = { olderThanDays, result: outcome.result };
        request.log.warn({ ...fields, reason: outcome.error }, 'Purge of temporary files failed');
        return reply
          .code(TEMP_PURGE_STATUS[outcome.result])
          .send({ error: outcome.error } satisfies ApiError);
      }
      const { count, bytes, failed, snapshot } = outcome;
      request.log.info({ olderThanDays, count, bytes, failed }, 'Temporary files purged');
      return { count, bytes, failed, snapshot } satisfies TempPurgeResult;
    },
  );

  // What uses the Host's memory, for the Memory page: read from /proc when asked (rate-limited).
  app.get(MEMORY_DETAIL_PATH, async (_request, reply) => {
    try {
      return (await memoryDetail.read()) satisfies MemoryDetail;
    } catch (error) {
      app.log.warn({ err: error }, 'Memory detail failed');
      return reply
        .code(503)
        .send({ error: "The Host's memory could not be read" } satisfies ApiError);
    }
  });

  // "Scan now". It takes nothing, so it can only walk what Disk space lists; one scan runs at
  // a time. The Origin check above makes it CSRF-safe.
  app.post(FOLDER_SCAN_PATH, async (_request, reply) => {
    if (folderScanner.scanNow().result === 'busy') {
      return reply.code(409).send({ error: 'A scan is already running' } satisfies ApiError);
    }
    return reply.code(202).send(folderScanner.snapshot satisfies FolderScan);
  });

  // Docker's Images, one row for each name and tag, as `docker images` lists them (ADR-0016),
  // each with the Containers created from it (ADR-0017).
  app.get(IMAGES_PATH, async (_request, reply) => {
    try {
      return { images: await images.rows() } satisfies ImagesSnapshot;
    } catch {
      return dockerUnavailable(reply);
    }
  });

  // Deletes an Image no Container uses (ADR-0017). It takes the Image ID's 64 hex digits and
  // one of its names typed to confirm; the server checks no Container, running or stopped, was
  // created from it, and never forces. The Origin check above makes it CSRF-safe.
  app.post<{ Params: { id: string }; Body: unknown }>(
    '/api/images/:id/delete',
    async (request, reply) => {
      const { id: hex } = request.params;
      const body = request.body;
      const confirmName =
        typeof body === 'object' && body !== null && 'confirmName' in body
          ? body.confirmName
          : undefined;
      const noSuchImage = () => reply.code(404).send({ error: 'No such Image' } satisfies ApiError);
      if (!IMAGE_ID_HEX.test(hex)) return noSuchImage();
      const id = `sha256:${hex}`;
      let outcome;
      try {
        outcome = await images.delete(id, confirmName);
      } catch {
        return dockerUnavailable(reply);
      }
      switch (outcome.result) {
        case 'unknown':
          return noSuchImage();
        case 'mismatch':
          return reply
            .code(400)
            .send({ error: "Type the Image's name to confirm deleting it" } satisfies ApiError);
        case 'busy':
          return reply
            .code(409)
            .send({ error: 'Another Image is being deleted' } satisfies ApiError);
        case 'in-use':
          request.log.warn({ image: id }, 'Image delete refused: in use');
          return reply.code(409).send({
            error: `In use by ${outcome.containers.join(', ')}; only unused Images can be deleted`,
          } satisfies ApiError);
        case 'failed': {
          const message = dockerErrorMessage(outcome.error);
          request.log.warn({ image: id, error: message }, 'Image delete failed');
          return reply.code(502).send({ error: message } satisfies ApiError);
        }
        case 'deleted':
          return { deleted: id };
      }
    },
  );

  // Docker's volumes and the Containers that use each (ADR-0015).
  app.get(VOLUMES_PATH, async (_request, reply) => {
    try {
      return (await volumes.snapshot()) satisfies VolumesSnapshot;
    } catch {
      return dockerUnavailable(reply);
    }
  });

  // Deletes an unused volume (ADR-0015). It takes the name and the same name typed again; the
  // server checks no Container, running or stopped, mounts it, and never forces. The Origin
  // check above makes it CSRF-safe.
  app.post<{ Params: { name: string }; Body: unknown }>(
    '/api/volumes/:name/delete',
    async (request, reply) => {
      const { name } = request.params;
      const body = request.body;
      const confirmName =
        typeof body === 'object' && body !== null && 'confirmName' in body
          ? body.confirmName
          : undefined;
      const noSuchVolume = () =>
        reply.code(404).send({ error: 'No such volume' } satisfies ApiError);
      if (!VOLUME_NAME.test(name)) return noSuchVolume();
      let outcome;
      try {
        outcome = await volumes.delete(name, confirmName);
      } catch {
        return dockerUnavailable(reply);
      }
      switch (outcome.result) {
        case 'unknown':
          return noSuchVolume();
        case 'mismatch':
          return reply
            .code(400)
            .send({ error: "Type the volume's name to confirm deleting it" } satisfies ApiError);
        case 'busy':
          return reply
            .code(409)
            .send({ error: 'Another volume is being deleted' } satisfies ApiError);
        case 'in-use':
          request.log.warn({ volume: name }, 'Volume delete refused: in use');
          return reply.code(409).send({
            error: `In use by ${outcome.containers.join(', ')}; only unused volumes can be deleted`,
          } satisfies ApiError);
        case 'failed': {
          const message = dockerErrorMessage(outcome.error);
          request.log.warn({ volume: name, error: message }, 'Volume delete failed');
          return reply.code(502).send({ error: message } satisfies ApiError);
        }
        case 'deleted':
          request.log.info({ volume: name }, 'Volume deleted');
          return { deleted: name };
      }
    },
  );

  app.get(STATS_PATH, async (): Promise<StatsOverview> => stats.overview());

  const statsUnavailable = (reply: FastifyReply) =>
    reply.code(503).send({ error: stats.error ?? 'Site Stats are unavailable' } satisfies ApiError);

  // A Hosted Site's stats. It takes an ID, never a URL, and a range from a closed set.
  app.get<{ Params: { id: string }; Querystring: { range?: string } }>(
    '/api/stats/sites/:id',
    async (request, reply) => {
      const { id } = request.params;
      const range = request.query.range ?? '7d';
      if (!isStatsRange(range)) {
        return reply
          .code(400)
          .send({ error: 'range must be 24h, 7d, 30d or 90d' } satisfies ApiError);
      }
      if (!stats.available) return statsUnavailable(reply);
      const result = SITE_ID.test(id) ? stats.siteStats(id, range) : null;
      if (result === null) {
        return reply.code(404).send({ error: 'No such Hosted Site' } satisfies ApiError);
      }
      return result satisfies SiteStats;
    },
  );

  // A Hosted Site's latest requests, read from the access logs. It takes an ID and a filter from
  // a closed set, never a path, a host or text to search for.
  app.get<{ Params: { id: string }; Querystring: { filter?: string } }>(
    '/api/stats/sites/:id/log',
    async (request, reply) => {
      const { id } = request.params;
      const filter = request.query.filter ?? 'all';
      if (!isSiteLogFilter(filter)) {
        return reply.code(400).send({ error: 'filter must be all or errors' } satisfies ApiError);
      }
      const result = SITE_ID.test(id) ? await stats.siteLog(id, filter) : null;
      if (result === null) {
        return reply.code(404).send({ error: 'No such Hosted Site' } satisfies ApiError);
      }
      return result satisfies SiteLog;
    },
  );

  // "Measure now": sizes every Hosted Site and Docker's disk usage. It takes nothing and only
  // reads (nothing is pruned); one runs at a time. The Origin check above makes it CSRF-safe.
  app.post(STATS_MEASURE_PATH, async (_request, reply) => {
    const outcome = stats.measureNow();
    if (outcome.result === 'unavailable') return statsUnavailable(reply);
    if (outcome.result === 'busy') {
      return reply.code(409).send({ error: 'Sizes are already being measured' } satisfies ApiError);
    }
    return reply.code(202).send(stats.measureState() satisfies StatsOverview['measure']);
  });

  const distDir = options.webDistDir ?? DEFAULT_WEB_DIST;
  if (existsSync(distDir)) {
    const files = await loadStaticFiles(distDir);
    const index = files.get('/index.html');
    if (!index) throw new Error(`${distDir} has no index.html`);

    for (const [urlPath, file] of files) {
      if (urlPath === '/index.html') continue;
      app.get(urlPath, { config: { public: true } }, async (_request, reply) =>
        reply.type(file.contentType).header('cache-control', file.cacheControl).send(file.body),
      );
    }

    const sendIndex = async (_request: FastifyRequest, reply: FastifyReply) =>
      reply.type(index.contentType).header('cache-control', 'no-cache').send(index.body);
    for (const page of PAGES) app.get(page, { config: { page: true } }, sendIndex);
    app.get('/login', { config: { public: true } }, async (request, reply) =>
      request.session ? reply.redirect('/', 302) : sendIndex(request, reply),
    );
  } else {
    app.log.warn({ distDir }, 'Built SPA not found; serving the API only');
  }

  app.setNotFoundHandler(async (_request, reply) =>
    reply.code(404).send({ error: 'Not found' } satisfies ApiError),
  );

  if (options.startSampler !== false) {
    app.addHook('onReady', async () => sampler.start());
    app.addHook('onClose', async () => sampler.stop());
  }
  app.addHook('onReady', async () => store.start());
  app.addHook('onClose', async () => store.stop());
  if (options.startSiteMonitor !== false) {
    app.addHook('onReady', async () => siteMonitor.start());
    app.addHook('onClose', async () => siteMonitor.stop());
  }
  if (options.startFolderScanner !== false) {
    app.addHook('onReady', async () => folderScanner.start());
  }
  app.addHook('onClose', async () => folderScanner.stop());
  if (options.startSiteStats !== false) {
    app.addHook('onReady', async () => stats.start());
  }
  app.addHook('onClose', async () => stats.stop());
  app.addHook('onReady', async () => alerts.start());
  app.addHook('onClose', async () => alerts.stop());

  return app;
}
