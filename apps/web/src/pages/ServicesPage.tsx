import { useState } from 'react';
import {
  HOST_SERVICES_PATH,
  hostServiceActionPath,
  type HostService,
  type HostServiceAction,
  type HostServiceActionResult,
  type HostServicesHelper,
  type HostServicesSnapshot,
  type HostServiceState,
} from '@lookout/shared';
import { postJson } from '../api.ts';
import {
  ActionStatus,
  ConfirmHostServiceDialog,
  HostServiceActions,
  type ActionProgress,
} from '../components/HostServiceActions.tsx';
import { REPO_URL } from '../components/footer/content.tsx';
import { formatBytes, formatDuration, formatPercent } from '../format.ts';
import { PageGrid } from '../grid/PageGrid.tsx';
import { useNow } from '../hooks.ts';
import { filterHostServices, shortName } from '../host-services.ts';
import { usePolledJson } from '../stats.ts';

/** How often the page asks again while it is open and its tab is showing. */
export const SERVICES_POLL_MS = 5000;

const HELP_URL = `${REPO_URL}#host-services`;

function StateBadge({ state }: { state: HostServiceState }) {
  return (
    <span
      className={`state${state === 'stopped' ? '' : ` state--${state}`}`}
      data-testid="service-state"
    >
      {state === 'failed' && <span aria-hidden="true">⚑ </span>}
      {state}
    </span>
  );
}

/** Why there are no actions, and what else is missing without the helper (PRD SVC-9). */
function HelperNote({ helper }: { helper: HostServicesHelper }) {
  if (helper === 'ok') return null;
  const how = (
    <a href={HELP_URL} target="_blank" rel="noopener noreferrer">
      {helper === 'off' ? 'How to add the helper' : 'How to put it right'}
    </a>
  );
  if (helper === 'off') {
    return (
      <div className="notice services__note" data-testid="services-helper-off">
        <p>
          Host Service Actions are off, and Host Services that failed are not shown. Both need
          Lookout&rsquo;s optional helper. {how}.
        </p>
      </div>
    );
  }
  return (
    <div
      className="notice notice--warn services__note"
      role="status"
      data-testid="services-helper-unreachable"
    >
      <p className="notice__title">The helper cannot be reached</p>
      <p>
        It is set up, but it is not answering. Until it does, nothing can be started or stopped here
        and Host Services that failed are not shown. {how}.
      </p>
    </div>
  );
}

const known = (value: string | null) => value ?? 'unknown';

function ServiceRow({
  service,
  now,
  actions,
  progress,
}: {
  service: HostService;
  now: number;
  /** Null when there are no Host Service Actions. */
  actions: { disabled: boolean; onChoose: (action: HostServiceAction) => void } | null;
  progress: ActionProgress | null;
}) {
  const { state, startedAt, memoryBytes, cpuPercent } = service;
  return (
    <li
      className={`row service${actions ? ' service--actions' : ''}${state === 'failed' ? ' row--flagged' : ''}`}
      data-testid="service-row"
      data-name={service.name}
      data-state={state}
    >
      <div className="row__main">
        <bdi className="row__name" data-testid="service-name">
          {shortName(service.name)}
        </bdi>
        <bdi className="service__description muted" data-testid="service-description">
          {service.description}
        </bdi>
      </div>
      <div className="row__status">
        <StateBadge state={state} />
        {state === 'running' && (
          <span className="muted" data-testid="service-uptime">
            Up {known(startedAt === null ? null : formatDuration((now - startedAt) / 1000))}
          </span>
        )}
      </div>
      <div className="row__stats muted">
        {state === 'running' && (
          <>
            <span data-testid="service-cpu">
              CPU {known(cpuPercent === null ? null : formatPercent(cpuPercent))}
            </span>
            <span data-testid="service-memory">
              Mem {known(memoryBytes === null ? null : formatBytes(memoryBytes))}
            </span>
          </>
        )}
      </div>
      {actions && (
        <HostServiceActions
          service={service}
          disabled={actions.disabled}
          refocus={progress !== null && progress.state !== 'pending'}
          onChoose={actions.onChoose}
        />
      )}
      {actions && (
        <div className="service__progress">
          <ActionStatus progress={progress} />
        </div>
      )}
    </li>
  );
}

export function HostServiceList({
  snapshot,
  now,
  onSnapshot,
}: {
  snapshot: HostServicesSnapshot;
  now: number;
  /** An action's answer holds every Host Service as it is after it. */
  onSnapshot: (snapshot: HostServicesSnapshot) => void;
}) {
  const [filter, setFilter] = useState('');
  const [progress, setProgress] = useState<ActionProgress | null>(null);
  const [confirming, setConfirming] = useState<{
    action: 'stop' | 'restart';
    service: HostService;
  } | null>(null);

  if (snapshot.unavailable !== null) {
    return (
      <div className="notice" role="status" data-testid="services-unavailable">
        <p>{snapshot.unavailable}</p>
      </div>
    );
  }

  const run = async (name: string, action: HostServiceAction) => {
    setConfirming(null);
    setProgress({ name, action, state: 'pending' });
    const result = await postJson<HostServiceActionResult>(hostServiceActionPath(name, action));
    if (result.ok) {
      onSnapshot(result.value.snapshot);
      setProgress({ name, action, state: 'done' });
    } else setProgress({ name, action, state: 'failed', error: result.message });
  };
  const choose = (service: HostService, action: HostServiceAction) => {
    if (action === 'start') void run(service.name, action);
    else setConfirming({ action, service });
  };

  const { services, helper } = snapshot;
  const shown = filterHostServices(services, filter);
  const hasRow = shown.some((service) => service.name === progress?.name);
  return (
    <>
      <HelperNote helper={helper} />
      <form className="filters" role="search" onSubmit={(event) => event.preventDefault()}>
        <label className="field filters__text">
          <span className="field__label">Filter</span>
          <input
            className="field__input"
            type="search"
            placeholder="Name or description"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </label>
      </form>
      <p className="muted" role="status" data-testid="services-count">
        Showing {shown.length} of {services.length} Host Services
      </p>
      {/* The one acted on may be filtered out, or gone: what became of it is still said. */}
      {!hasRow && progress && <ActionStatus progress={progress} />}
      {shown.length === 0 ? (
        <p className="muted" data-testid="services-empty">
          {services.length === 0 ? 'No Host Services are running.' : 'No Host Services match.'}
        </p>
      ) : (
        <ul className="rows">
          {shown.map((service) => (
            <ServiceRow
              key={service.name}
              service={service}
              now={now}
              actions={
                helper === 'ok'
                  ? {
                      disabled: progress?.state === 'pending',
                      onChoose: (action) => choose(service, action),
                    }
                  : null
              }
              progress={progress?.name === service.name ? progress : null}
            />
          ))}
        </ul>
      )}
      {confirming && (
        <ConfirmHostServiceDialog
          action={confirming.action}
          service={confirming.service}
          onConfirm={() => void run(confirming.service.name, confirming.action)}
          onCancel={() => setConfirming(null)}
        />
      )}
    </>
  );
}

/**
 * The programs systemd runs on the Host outside Docker (PRD §15): what each uses, and, with
 * the helper (ADR-0019), Start, Stop and Restart.
 */
export function ServicesPage() {
  const loaded = usePolledJson<HostServicesSnapshot>(HOST_SERVICES_PATH, () => SERVICES_POLL_MS, {
    whileVisible: true,
  });
  const [acted, setActed] = useState<HostServicesSnapshot | null>(null);
  const now = useNow(SERVICES_POLL_MS);
  // Whichever began last: a poll already on its way when an action ended is older than its answer.
  const snapshot =
    acted && (!loaded.value || acted.readAt >= loaded.value.readAt) ? acted : loaded.value;
  return (
    <PageGrid
      page="services"
      title="Host Services"
      widgets={{
        'services.list': (
          <>
            {loaded.error && (
              <p className="error" role="alert" data-testid="services-error">
                {loaded.error}
              </p>
            )}
            {snapshot ? (
              <HostServiceList snapshot={snapshot} now={now} onSnapshot={setActed} />
            ) : (
              !loaded.error && (
                <p className="muted" role="status">
                  Loading Host Services…
                </p>
              )
            )}
          </>
        ),
      }}
    />
  );
}
