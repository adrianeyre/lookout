import {
  compareHostServices,
  type HostService,
  type HostServiceFailure,
  type HostServiceWarning,
  type StartsAtBoot,
} from '@lookout/shared';

/** A Host Service's name as the page shows it: `.service` says nothing here. */
export function shortName(name: string): string {
  return name.replace(/\.service$/, '');
}

/** The Host Services whose name or description holds `text`, in any case. */
export function filterHostServices(services: readonly HostService[], text: string): HostService[] {
  const wanted = text.trim().toLowerCase();
  if (wanted === '') return [...services];
  return services.filter(
    ({ name, description }) =>
      name.toLowerCase().includes(wanted) || description.toLowerCase().includes(wanted),
  );
}

/** How the list can be sorted. Failed ones come first in each. */
export const HOST_SERVICE_SORTS = { name: 'Name', cpu: 'CPU', memory: 'Memory' } as const;
export type HostServiceSort = keyof typeof HOST_SERVICE_SORTS;

export function isHostServiceSort(value: unknown): value is HostServiceSort {
  return typeof value === 'string' && Object.hasOwn(HOST_SERVICE_SORTS, value);
}

/** By name, or by what uses the most first; unknown figures last. */
export function sortHostServices(
  services: readonly HostService[],
  sort: HostServiceSort,
): HostService[] {
  const figure = ({ cpuPercent, memoryBytes }: HostService) =>
    (sort === 'cpu' ? cpuPercent : memoryBytes) ?? -1;
  return [...services].sort((a, b) => {
    const sameGroup = (a.state === 'failed') === (b.state === 'failed');
    const byFigure = sort === 'name' || !sameGroup ? 0 : figure(b) - figure(a);
    return byFigure || compareHostServices(a, b);
  });
}

export const HOST_SERVICE_WARNINGS: Record<HostServiceWarning, string> = {
  'out-of-memory': 'Ran out of memory',
  'near-memory-limit': 'Near its memory limit',
};

export const STARTS_AT_BOOT: Record<StartsAtBoot, string> = {
  yes: 'Yes',
  no: 'No',
  'on-demand': 'When something needs it',
};

const RESTARTS: Partial<Record<string, string>> = {
  no: 'Never',
  always: 'Always',
  'on-success': 'When it ends normally',
  'on-failure': 'When it fails',
  'on-abnormal': 'When it crashes or hangs',
  'on-abort': 'When it crashes',
  'on-watchdog': 'When it hangs',
};

/** When systemd restarts it, in words; a policy with none is shown as systemd has it. */
export function restartText(policy: string): string {
  return RESTARTS[policy] ?? policy;
}

const FAILURES: Partial<Record<string, string>> = {
  'exit-code': 'It ended with an error',
  signal: 'It was killed',
  'core-dump': 'It crashed',
  timeout: 'It took too long to start or stop',
  watchdog: 'It stopped responding',
  'start-limit-hit': 'It failed too many times in a row, so systemd stopped trying',
  'oom-kill': 'The Host ran out of memory for it',
  protocol: 'It did not tell systemd it had started',
  resources: 'systemd could not set up what it needs',
  'exec-condition': 'A check before it starts said not to',
};

/** Why it failed, in words; a reason with none is shown as systemd has it. */
export function failureText({ result }: HostServiceFailure): string {
  return FAILURES[result] ?? (result === '' ? 'Unknown' : result);
}

const SIGNALS: Partial<Record<number, string>> = {
  1: 'SIGHUP',
  2: 'SIGINT',
  3: 'SIGQUIT',
  4: 'SIGILL',
  6: 'SIGABRT',
  7: 'SIGBUS',
  8: 'SIGFPE',
  9: 'SIGKILL',
  11: 'SIGSEGV',
  13: 'SIGPIPE',
  15: 'SIGTERM',
};

export function signalText(signal: number): string {
  const name = SIGNALS[signal];
  return name === undefined ? String(signal) : `${signal} (${name})`;
}

/**
 * One line of a unit file's Documentation=: a web address as a link, a manual page as
 * `sshd(8)`, anything else as it is. Only http and https are ever links.
 */
export function documentationOf(text: string): { text: string; href: string | null } {
  if (/^https?:\/\//i.test(text) && URL.canParse(text)) return { text, href: text };
  return { text: text.replace(/^man:(?=.)/, 'Manual page '), href: null };
}
