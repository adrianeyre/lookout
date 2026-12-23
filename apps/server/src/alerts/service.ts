import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ALERT_EMAIL_GAP_MINUTES,
  ALERT_KINDS,
  defaultAlertSettings,
  isEmailAddress,
  type AlertSettings,
  type AlertsInfo,
} from '@lookout/shared';
import type { AlertEmail, AlertVariables, SendAlert } from './mailer.ts';
import type { Readings } from './readings.ts';
import { AlertTracker, type AlertRecord } from './tracker.ts';

/** What Settings chose, in LOOKOUT_DATA_DIR. */
export const ALERT_SETTINGS_FILE = 'alerts.json';
/** What has been emailed about, in LOOKOUT_DATA_DIR, so a restart does not send it again. */
export const ALERT_STATE_FILE = 'alerts-state.json';

const MINUTE_MS = 60_000;
const DEFAULT_CHECK_MS = 30_000;
const GAP_MS = ALERT_EMAIL_GAP_MINUTES * MINUTE_MS;
const MAX_RETRY_MS = 60 * MINUTE_MS;
/** An email that could not be sent is tried again as it was for this long, then rewritten. */
const OUTBOX_MS = 60 * MINUTE_MS;
/** The most problems one email lists. */
const MAX_LISTED = 20;
const TEST_GAP_MS = 30_000;

interface Log {
  info(object: object, message: string): void;
  warn(object: object, message: string): void;
}

export interface AlertServiceOptions {
  dataDir: string | null;
  /** Null when no email server is configured. */
  send: SendAlert | null;
  read: () => Readings;
  hostName: () => string;
  dashboardUrl: string | null;
  log: Log;
  now: () => number;
  checkMs?: number;
}

interface SavedState {
  lastSentAt: number | null;
  records: AlertRecord[];
}

interface Outgoing {
  email: AlertEmail;
  problems: string[];
  fixed: string[];
  createdAt: number;
}

export type TestResult =
  | { result: 'sent' }
  | { result: 'no-address' }
  | { result: 'limited'; retryAfterMs: number }
  | { result: 'failed'; error: string };

/** Watches the Host's problems and emails about the ones that last (ADR-0018). */
export class AlertService {
  readonly #options: AlertServiceOptions;
  #settings: AlertSettings;
  readonly #tracker: AlertTracker;
  #lastSentAt: number | null;
  #lastError: string | null = null;
  #savedState = '';
  #outgoing: Outgoing | null = null;
  #failures = 0;
  #nextTryAt = 0;
  #lastTestAt = -Infinity;
  #timer: NodeJS.Timeout | undefined;
  #running = false;
  #checking: Promise<void> | null = null;

  private constructor(options: AlertServiceOptions, settings: AlertSettings, state: SavedState) {
    this.#options = options;
    this.#settings = settings;
    this.#tracker = new AlertTracker(state.records);
    this.#lastSentAt = state.lastSentAt;
  }

  static async open(options: AlertServiceOptions): Promise<AlertService> {
    const { dataDir, log } = options;
    const read = async (file: string): Promise<unknown> => {
      if (dataDir === null) return null;
      try {
        return JSON.parse(await readFile(join(dataDir, file), 'utf8'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          log.warn({}, `Ignoring an unreadable ${file}`);
        }
        return null;
      }
    };
    return new AlertService(
      options,
      settingsFrom(await read(ALERT_SETTINGS_FILE)),
      stateFrom(await read(ALERT_STATE_FILE)),
    );
  }

  get info(): AlertsInfo {
    return {
      configured: this.#options.send !== null,
      saveable: this.#options.dataDir !== null,
      settings: this.#settings,
      lastSentAt: this.#lastSentAt,
      lastError: this.#lastError,
    };
  }

  /** Keeps what Settings chose, surviving restarts. Throws if it cannot be written. */
  async save(settings: AlertSettings): Promise<void> {
    await this.#write(ALERT_SETTINGS_FILE, JSON.stringify(settings));
    this.#settings = settings;
    // An email written for the old choices is written again for the new ones.
    this.#outgoing = null;
    this.#lastError = null;
    this.#nextTryAt = 0;
    this.#failures = 0;
  }

  async sendTest(): Promise<TestResult> {
    const { send, now } = this.#options;
    const to = this.#settings.email;
    if (send === null || to === '') return { result: 'no-address' };
    const wait = this.#lastTestAt + TEST_GAP_MS - now();
    if (wait > 0) return { result: 'limited', retryAfterMs: wait };
    this.#lastTestAt = now();
    const outcome = await send({
      to,
      idempotencyKey: randomUUID(),
      variables: this.#variables('Alerts are working', [], []),
    });
    this.#lastError = outcome.ok ? null : outcome.error;
    return outcome.ok ? { result: 'sent' } : { result: 'failed', error: outcome.error };
  }

  start(): void {
    if (this.#running || this.#options.send === null) return;
    this.#running = true;
    const wait = () => {
      if (!this.#running) return;
      this.#timer = setTimeout(
        () => void this.check().finally(wait),
        this.#options.checkMs ?? DEFAULT_CHECK_MS,
      );
    };
    wait();
  }

  async stop(): Promise<void> {
    this.#running = false;
    clearTimeout(this.#timer);
    await this.#checking;
  }

  /** Looks once at everything, and sends an email if one is due. */
  check(): Promise<void> {
    this.#checking ??= this.#check()
      .catch((error: unknown) => this.#options.log.warn({ err: error }, 'Alert check failed'))
      .finally(() => {
        this.#checking = null;
      });
    return this.#checking;
  }

  async #check(): Promise<void> {
    const { send, now, read, log } = this.#options;
    if (send === null) return;
    const at = now();
    if (this.#settings.email === '') {
      this.#tracker.clear();
      this.#outgoing = null;
      await this.#saveState();
      return;
    }
    this.#tracker.update(read(), this.#settings.kinds, at);
    const outgoing = this.#next(at);
    if (outgoing) {
      this.#outgoing = outgoing;
      const outcome = await send(outgoing.email);
      if (outcome.ok) {
        this.#tracker.sent(outgoing.problems, outgoing.fixed, at);
        this.#outgoing = null;
        this.#lastSentAt = at;
        this.#lastError = null;
        this.#failures = 0;
        log.info(
          { problems: outgoing.problems.length, fixed: outgoing.fixed.length },
          'Alert email sent',
        );
      } else {
        if (!outcome.uncertain) this.#outgoing = null;
        this.#lastError = outcome.error;
        this.#nextTryAt = at + Math.min(MINUTE_MS * 2 ** this.#failures, MAX_RETRY_MS);
        this.#failures += 1;
        log.warn({ error: outcome.error }, 'Alert email could not be sent; it will be tried again');
      }
    }
    await this.#saveState();
  }

  /** The email to send now, or null. */
  #next(at: number): Outgoing | null {
    if (at < this.#nextTryAt) return null;
    if (this.#outgoing && at - this.#outgoing.createdAt < OUTBOX_MS) return this.#outgoing;
    if (this.#lastSentAt !== null && at - this.#lastSentAt < GAP_MS) return null;
    const { problems, fixed } = this.#tracker.due(at);
    if (problems.length + fixed.length === 0) return null;
    return {
      createdAt: at,
      problems: problems.map((record) => record.key),
      fixed: fixed.map((record) => record.key),
      email: {
        to: this.#settings.email,
        idempotencyKey: randomUUID(),
        variables: this.#variables(
          titleFor(problems, fixed),
          listed(problems, (r) => `${r.detail}, for ${duration(at - r.from)}`),
          listed(fixed, (r) => `Over after ${duration((r.okSince ?? at) - r.from)}`),
        ),
      },
    };
  }

  #variables(
    title: string,
    problems: AlertVariables['problems'],
    fixed: AlertVariables['fixed'],
  ): AlertVariables {
    const { hostName, dashboardUrl, now } = this.#options;
    return {
      title,
      hostName: hostName(),
      sentAt: new Intl.DateTimeFormat('en-GB', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZoneName: 'short',
      }).format(now()),
      problems,
      fixed,
      ...(dashboardUrl === null ? {} : { dashboardUrl }),
    };
  }

  async #saveState(): Promise<void> {
    if (this.#options.dataDir === null) return;
    // What has not been emailed about is not kept, so watching writes nothing by itself.
    const records = this.#tracker.records.filter(
      (record) => record.state !== 'pending' || record.sentAt !== null,
    );
    const text = JSON.stringify({ lastSentAt: this.#lastSentAt, records } satisfies SavedState);
    const essence = JSON.stringify([
      this.#lastSentAt,
      records.map((record) => [record.key, record.state, record.sentAt]),
    ]);
    if (essence === this.#savedState) return;
    try {
      await this.#write(ALERT_STATE_FILE, text);
      this.#savedState = essence;
    } catch (error) {
      // A full disk is one of the things to email about, so carry on from memory.
      this.#options.log.warn({ err: error }, `Could not write ${ALERT_STATE_FILE}`);
    }
  }

  async #write(name: string, text: string): Promise<void> {
    if (this.#options.dataDir === null) throw new Error('No data directory to keep Alerts in');
    const file = join(this.#options.dataDir, name);
    const temporary = `${file}.${process.pid}.tmp`;
    // Written whole and then renamed, so a crash never leaves half a file.
    await writeFile(temporary, text, { mode: 0o600 });
    await rename(temporary, file);
  }
}

function titleFor(problems: AlertRecord[], fixed: AlertRecord[]): string {
  if (problems.length === 1) return problems[0]!.title;
  if (problems.length > 1) return `${problems.length} problems need attention`;
  if (fixed.length === 1) return `Back to normal: ${fixed[0]!.title}`;
  return `${fixed.length} problems are over`;
}

function listed(records: AlertRecord[], detail: (record: AlertRecord) => string) {
  const items = records
    .slice(0, MAX_LISTED)
    .map((record) => ({ title: record.title, detail: detail(record) }));
  const more = records.length - items.length;
  if (more > 0) items.push({ title: `And ${more} more`, detail: 'Open Lookout to see them all' });
  return items;
}

/** "5 minutes", "3 hours", "2 days": as coarse as an email needs. */
export function duration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE_MS));
  const [count, unit] =
    minutes < 120
      ? [minutes, 'minute']
      : minutes < 48 * 60
        ? [Math.round(minutes / 60), 'hour']
        : [Math.round(minutes / 1440), 'day'];
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

/** Saved settings, with the starting choice for anything missing or invalid. */
function settingsFrom(saved: unknown): AlertSettings {
  const settings = defaultAlertSettings();
  const { email, kinds } = (saved ?? {}) as { email?: unknown; kinds?: unknown };
  if (typeof email === 'string' && isEmailAddress(email)) settings.email = email;
  const chosen = (kinds ?? {}) as Record<string, unknown>;
  for (const kind of ALERT_KINDS) {
    if (typeof chosen[kind] === 'boolean') settings.kinds[kind] = chosen[kind];
  }
  return settings;
}

function stateFrom(saved: unknown): SavedState {
  const { lastSentAt, records } = (saved ?? {}) as Partial<Record<keyof SavedState, unknown>>;
  return {
    lastSentAt: typeof lastSentAt === 'number' ? lastSentAt : null,
    records: Array.isArray(records) ? records.filter(isRecord) : [],
  };
}

function isRecord(value: unknown): value is AlertRecord {
  const record = (value ?? {}) as Record<string, unknown>;
  return (
    typeof record.key === 'string' &&
    typeof record.title === 'string' &&
    typeof record.detail === 'string' &&
    typeof record.since === 'number' &&
    typeof record.from === 'number' &&
    typeof record.delayMs === 'number' &&
    (record.sentAt === null || typeof record.sentAt === 'number') &&
    (ALERT_KINDS as readonly unknown[]).includes(record.kind) &&
    ['pending', 'alerted', 'recovered', 'quiet'].includes(record.state as string)
  );
}
