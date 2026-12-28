import { useState } from 'react';
import {
  hostServiceDetailPath,
  type HostServiceAbout,
  type HostServiceDetail,
  type HostServiceHealth,
  type HostServicesSnapshot,
  type HostServiceUsage,
} from '@lookout/shared';
import { Card, Stat } from '../components/Card.tsx';
import {
  ActionStatus,
  HostServiceActions,
  useHostServiceAction,
} from '../components/HostServiceActions.tsx';
import { Link } from '../components/Link.tsx';
import { formatBytes, formatDuration, formatPercent, formatTimestamp } from '../format.ts';
import { PageGrid } from '../grid/PageGrid.tsx';
import { useNow } from '../hooks.ts';
import {
  STARTS_AT_BOOT,
  documentationOf,
  failureText,
  restartText,
  shortName,
  signalText,
} from '../host-services.ts';
import { PATHS } from '../router.ts';
import { usePolledJson } from '../stats.ts';
import { HelperNote, SERVICES_POLL_MS, StateBadge, WarningBadges } from './ServicesPage.tsx';

const count = (value: number) => value.toLocaleString('en');

/** A figure, or nothing at all when the Host does not give it. */
function Figure({
  label,
  value,
  format,
  testId,
}: {
  label: string;
  value: number | null;
  format: (value: number) => string;
  testId?: string;
}) {
  return value === null ? null : <Stat label={label} value={format(value)} testId={testId} />;
}

const hasUsage = (usage: HostServiceUsage | null) =>
  usage !== null && Object.values(usage).some((value) => value !== null);

function UsageCard({ usage }: { usage: HostServiceUsage }) {
  return (
    <Card title="Usage" testId="service-usage">
      <dl className="stats">
        <Figure
          label="Most memory at once"
          value={usage.memoryPeakBytes}
          format={(bytes) => `${formatBytes(bytes)}, cached files included`}
          testId="service-memory-peak"
        />
        <Figure label="Swap" value={usage.swapBytes} format={formatBytes} />
        <Figure label="Read from disc" value={usage.readBytes} format={formatBytes} />
        <Figure label="Written to disc" value={usage.writtenBytes} format={formatBytes} />
        <Figure label="Tasks" value={usage.tasks} format={count} testId="service-tasks" />
        <Figure label="Most tasks at once" value={usage.tasksPeak} format={count} />
      </dl>
      <p className="muted">Since it started.</p>
    </Card>
  );
}

const PRESSURES = [
  ['cpu', 'Waiting for CPU'],
  ['memory', 'Waiting for memory'],
  ['io', 'Waiting for discs'],
] as const;

/** Only pressure there is: 0% would say nothing three times over. */
const pressures = ({ pressure }: HostServiceHealth) =>
  PRESSURES.filter(([kind]) => (pressure[kind] ?? 0) > 0);

const hasHealth = (health: HostServiceHealth | null) =>
  health !== null &&
  (health.outOfMemoryKills !== null ||
    health.memoryLimitBytes !== null ||
    health.taskLimit !== null ||
    pressures(health).length > 0);

function HealthCard({ health }: { health: HostServiceHealth }) {
  return (
    <Card title="Health" testId="service-health">
      <dl className="stats">
        <Figure
          label="Killed for want of memory"
          value={health.outOfMemoryKills}
          format={(kills) =>
            kills === 0 ? 'Never' : kills === 1 ? 'Once' : `${count(kills)} times`
          }
          testId="service-oom"
        />
        <Figure label="Memory limit" value={health.memoryLimitBytes} format={formatBytes} />
        <Figure label="Task limit" value={health.taskLimit} format={count} />
        {pressures(health).map(([kind, label]) => (
          <Stat
            key={kind}
            label={label}
            value={`${formatPercent(health.pressure[kind])} of the last minute`}
            testId={`service-pressure-${kind}`}
          />
        ))}
      </dl>
    </Card>
  );
}

function AboutCard({ about }: { about: HostServiceAbout }) {
  const user = about.temporaryUser ? 'A temporary user of its own' : about.user;
  return (
    <Card title="About" testId="service-about">
      <dl className="stats">
        {about.startsAtBoot && (
          <Stat
            label="Starts at boot"
            value={STARTS_AT_BOOT[about.startsAtBoot]}
            testId="service-boot"
          />
        )}
        <Stat
          label="Restarted"
          value={restartText(about.restart)}
          testId="service-restart-policy"
        />
        {user !== null && <Stat label="Runs as" value={<bdi>{user}</bdi>} testId="service-user" />}
        {about.package !== null && (
          <Stat label="Package" value={<bdi>{about.package}</bdi>} testId="service-package" />
        )}
        <Stat
          label="Unit file"
          value={
            <code>
              <bdi>{about.unitFile}</bdi>
            </code>
          }
        />
        {about.documentation.length > 0 && (
          <Stat
            label="Documentation"
            testId="service-docs"
            value={
              <ul className="plain-list">
                {about.documentation.map(documentationOf).map(({ text, href }, index) => (
                  <li key={index}>
                    {href === null ? (
                      <bdi>{text}</bdi>
                    ) : (
                      <a href={href} target="_blank" rel="noopener noreferrer">
                        <bdi>{text}</bdi>
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            }
          />
        )}
      </dl>
    </Card>
  );
}

function NowCard({ detail, now }: { detail: HostServiceDetail; now: number }) {
  const { service, systemd, helper } = detail;
  const running = service.state === 'running';
  const known = (value: string | null) => value ?? 'unknown';
  return (
    <Card title="Now" testId="service-now">
      {!running && (
        <p className="muted" data-testid="service-not-running">
          {helper === 'ok'
            ? 'It is not running.'
            : 'It is not running. Without the helper, Lookout cannot tell whether it was stopped or failed.'}
        </p>
      )}
      <dl className="stats">
        {systemd && (
          <Stat
            label="systemd’s state"
            value={<bdi>{systemd.subState}</bdi>}
            testId="service-substate"
          />
        )}
        {running && (
          <>
            <Stat
              label="Up"
              value={known(
                service.startedAt === null
                  ? null
                  : `${formatDuration((now - service.startedAt) / 1000)}, since ${formatTimestamp(service.startedAt)}`,
              )}
              testId="service-uptime"
            />
            <Stat
              label="CPU"
              value={known(
                service.cpuPercent === null
                  ? null
                  : `${formatPercent(service.cpuPercent)} of a core`,
              )}
              testId="service-cpu"
            />
            <Stat
              label="Memory"
              value={known(service.memoryBytes === null ? null : formatBytes(service.memoryBytes))}
              testId="service-memory"
            />
          </>
        )}
        {systemd && (
          <Figure
            label="Restarted by systemd"
            value={systemd.restarts}
            format={(times) =>
              times === 1 ? 'Once' : times === 0 ? 'Never' : `${count(times)} times`
            }
            testId="service-restarts"
          />
        )}
      </dl>
    </Card>
  );
}

export function ServiceView({
  detail,
  now,
  onSnapshot,
}: {
  detail: HostServiceDetail;
  now: number;
  onSnapshot: (snapshot: HostServicesSnapshot) => void;
}) {
  const { service, usage, health, about, systemd, helper, listed } = detail;
  const { progress, choose, dialog } = useHostServiceAction(onSnapshot);
  const failure = service.state === 'failed' ? (systemd?.failure ?? null) : null;
  const shown = {
    'service.failure': failure !== null,
    'service.usage': hasUsage(usage),
    'service.health': hasHealth(health),
    'service.about': about !== null,
  };
  return (
    <>
      <PageGrid
        page="service"
        title={shortName(service.name)}
        head={
          <div className="detail__head">
            <h1 className="page-title" data-testid="service-title">
              <bdi>{shortName(service.name)}</bdi>
            </h1>
            <div className="row__status">
              {/* Without the helper a failed one looks stopped, so it is not called either. */}
              {(service.state !== 'stopped' || helper === 'ok') && (
                <StateBadge state={service.state} />
              )}
              <WarningBadges service={service} />
            </div>
            <bdi className="service__description muted" data-testid="service-description">
              {service.description}
            </bdi>
            {helper === 'ok' && listed && (
              <HostServiceActions
                service={service}
                disabled={progress?.state === 'pending'}
                refocus={progress !== null && progress.state !== 'pending'}
                onChoose={(action) => choose(service, action)}
              />
            )}
            <ActionStatus progress={progress} />
          </div>
        }
        empty={Object.entries(shown)
          .filter(([, isShown]) => !isShown)
          .map(([id]) => id)}
        widgets={{
          'service.failure': failure && (
            <Card title="Failure" testId="service-failure">
              <dl className="stats">
                <Stat label="Why" value={failureText(failure)} testId="service-failure-why" />
                <Figure label="Exit code" value={failure.exitCode} format={String} />
                <Figure label="Signal" value={failure.signal} format={signalText} />
              </dl>
              <p className="muted">
                On the Host, <code>journalctl -u {service.name}</code> says more.
              </p>
            </Card>
          ),
          'service.now': <NowCard detail={detail} now={now} />,
          'service.usage': usage && <UsageCard usage={usage} />,
          'service.about': about && <AboutCard about={about} />,
          'service.health': health && <HealthCard health={health} />,
        }}
      />
      {dialog}
      <HelperNote helper={helper} />
    </>
  );
}

/** Everything about one Host Service, at /services/:name (PRD §15). */
export function ServicePage({ name }: { name: string }) {
  const loaded = usePolledJson<HostServiceDetail>(
    hostServiceDetailPath(name),
    () => SERVICES_POLL_MS,
    { whileVisible: true },
  );
  const [acted, setActed] = useState<HostServicesSnapshot | null>(null);
  const now = useNow(SERVICES_POLL_MS);
  const onSnapshot = (snapshot: HostServicesSnapshot) => {
    setActed(snapshot);
    loaded.refresh();
  };
  let detail = loaded.value;
  // Until the page has asked again, an action's answer is newer than what it last read.
  if (detail && acted && acted.readAt > detail.readAt) {
    const { name: id } = detail.service;
    const service = acted.services.find((other) => other.name === id);
    if (service) {
      detail = { ...detail, service };
      if (service.state !== 'running') detail = { ...detail, usage: null, health: null };
      if (service.state !== loaded.value!.service.state) detail = { ...detail, systemd: null };
    }
  }
  return (
    <>
      <p className="back">
        <Link href={PATHS.services} className="button button--quiet button--back">
          <span aria-hidden="true">←</span> All Host Services
        </Link>
      </p>
      {loaded.error && (
        <p className="error" role="alert" data-testid="service-error">
          {loaded.error}
        </p>
      )}
      {detail ? (
        <ServiceView detail={detail} now={now} onSnapshot={onSnapshot} />
      ) : (
        !loaded.error && (
          <p className="muted" role="status">
            Loading…
          </p>
        )
      )}
    </>
  );
}
