/**
 * Alerts (ADR-0018): the emails Lookout sends when something on the Host stays wrong. Shared by
 * the server, which decides when to send one, and Settings, where each is turned on or off.
 */

export const ALERTS_PATH = '/api/alerts';
export const ALERTS_TEST_PATH = '/api/alerts/test';

export const ALERT_KINDS = [
  'container',
  'site',
  'certificate',
  'disk',
  'memory',
  'cpu',
  'docker',
  'recovery',
] as const;

export type AlertKind = (typeof ALERT_KINDS)[number];

/** A kind of problem, as opposed to "back to normal" emails, which report the end of one. */
export type ProblemKind = Exclude<AlertKind, 'recovery'>;

export interface AlertKindInfo {
  label: string;
  hint: string;
  /** Whether it is on until Settings says otherwise. */
  initial: boolean;
}

/** How long each problem must last before it is worth an email, in minutes. */
export const ALERT_DELAY_MINUTES: Readonly<Record<ProblemKind, number>> = {
  container: 5,
  site: 5,
  certificate: 10,
  disk: 10,
  memory: 15,
  cpu: 30,
  docker: 5,
};

/** At most one Alert email in this many minutes; whatever else comes up waits and is grouped. */
export const ALERT_EMAIL_GAP_MINUTES = 15;
/** The same problem is not emailed about again within this many hours, however it comes and goes. */
export const ALERT_REPEAT_HOURS = 6;

const after = (kind: ProblemKind) => `for ${ALERT_DELAY_MINUTES[kind]} minutes`;

export const ALERT_KIND_INFO: Readonly<Record<AlertKind, AlertKindInfo>> = {
  container: {
    label: 'Container problems',
    hint: `Unhealthy, restarting or failed ${after('container')}. Stopping one is not a problem.`,
    initial: true,
  },
  site: {
    label: 'Website down',
    hint: `Every check has failed ${after('site')}`,
    initial: true,
  },
  certificate: {
    label: 'Certificate problems',
    hint: 'Expired, about to expire, not trusted or for another name',
    initial: true,
  },
  disk: {
    label: 'Disk nearly full',
    hint: `At red ${after('disk')}`,
    initial: true,
  },
  memory: {
    label: 'Memory nearly full',
    hint: `At red ${after('memory')}`,
    initial: true,
  },
  cpu: {
    label: 'CPU busy',
    hint: `At red ${after('cpu')}`,
    initial: false,
  },
  docker: {
    label: 'Docker unavailable',
    hint: `Lookout cannot reach Docker ${after('docker')}`,
    initial: true,
  },
  recovery: {
    label: 'Back to normal',
    hint: 'Also email when a problem you were told about is over',
    initial: false,
  },
};

/** What Settings chooses. */
export interface AlertSettings {
  /** Where Alerts go. Empty sends none. */
  email: string;
  kinds: Record<AlertKind, boolean>;
}

/** GET and POST /api/alerts. */
export interface AlertsInfo {
  /** Whether LOOKOUT_EMAIL_URL and LOOKOUT_EMAIL_API_KEY are set, so an email can be sent. */
  configured: boolean;
  /** Whether there is a data directory to keep the choices in (LOOKOUT_DATA_DIR). */
  saveable: boolean;
  settings: AlertSettings;
  /** When the last Alert email was accepted, ms since the epoch, or null if none has been. */
  lastSentAt: number | null;
  /** Why the latest email could not be sent, or null if it was (or none was tried). */
  lastError: string | null;
}

export function defaultAlertSettings(): AlertSettings {
  return {
    email: '',
    kinds: Object.fromEntries(
      ALERT_KINDS.map((kind) => [kind, ALERT_KIND_INFO[kind].initial]),
    ) as Record<AlertKind, boolean>,
  };
}

export const MAX_EMAIL_LENGTH = 254;

/** One plain address, such as "you@example.com": no display name, list or white space. */
export function isEmailAddress(value: string): boolean {
  return (
    value.length <= MAX_EMAIL_LENGTH &&
    /^[^\s@<>()[\]\\,;:"]{1,64}@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/i.test(
      value,
    )
  );
}
