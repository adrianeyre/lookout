import { useState } from 'react';
import {
  SOFTWARE_PATH,
  type SoftwareEntry,
  type SoftwareSnapshot,
  type SoftwareState,
  type SoftwareVersion,
} from '@lookout/shared';
import { postJson } from '../api.ts';
import { Card } from '../components/Card.tsx';
import { formatTimestamp } from '../format.ts';
import { usePolledJson } from '../stats.ts';

/**
 * How often the open page asks again. The server answers from its hour-long cache, so this
 * only picks up a read that another tab's Refresh or the cache's expiry made.
 */
export const SOFTWARE_POLL_MS = 5 * 60_000;

function StatePill({ state }: { state: SoftwareState }) {
  return (
    <span
      className={`state software__state software__state--${state}`}
      data-testid="software-state"
    >
      {state}
    </span>
  );
}

/**
 * apt's candidate: an update badge when it is newer (the plain version, or the full one when
 * only the Debian revision moved), or "latest" when the installed version is apt's newest.
 */
function Candidate({ version }: { version: SoftwareVersion }) {
  const candidate = version.candidate;
  if (!candidate) return null;
  if (!candidate.newer) {
    return (
      <span className="muted software__latest" data-testid="software-latest" title={candidate.full}>
        latest
      </span>
    );
  }
  const shown = candidate.version === version.version ? candidate.full : candidate.version;
  return (
    <span className="software__update" data-testid="software-update" title={candidate.full}>
      <span aria-hidden="true">↑ </span>
      update available: {shown}
    </span>
  );
}

function Version({ version }: { version: SoftwareVersion }) {
  return (
    <li className="software__version" data-testid="software-version">
      <span className="software__number" title={version.full} data-testid="software-number">
        {version.version}
      </span>
      {version.isDefault && (
        <span className="software__default" data-testid="software-default">
          default
        </span>
      )}
      {version.with && <span className="muted">with {version.with}</span>}
      <Candidate version={version} />
    </li>
  );
}

function SoftwareRow({ entry }: { entry: SoftwareEntry }) {
  return (
    <li className="software__row" data-testid="software-entry" data-id={entry.id}>
      <div className="software__name">
        <strong data-testid="software-name">{entry.name}</strong>
        {entry.state && <StatePill state={entry.state} />}
      </div>
      <ul className="software__versions">
        {entry.versions.map((version, index) => (
          <Version key={`${version.full}/${version.with ?? ''}/${index}`} version={version} />
        ))}
      </ul>
      <p className="software__source muted" data-testid="software-source">
        <span className="visually-hidden">Source: </span>
        {entry.source} · <code>{entry.sourceDetail}</code>
      </p>
    </li>
  );
}

function UpdatesNote({ updates }: { updates: SoftwareSnapshot['updates'] }) {
  if (updates === 'checked') return null;
  return (
    <p className="muted" data-testid="software-updates-note">
      {updates === 'stale'
        ? "Updates are not shown: apt's package lists are over 30 days old. Run apt update on the Host to see them."
        : "Updates are not shown: apt's package lists could not be read."}
    </p>
  );
}

/**
 * Notable software installed on the Host and the versions it runs (#35), with updates apt
 * offers (#36). Docker is the Docker page's. Read from the Host's files on request and kept
 * on the server for an hour; Refresh reads them again.
 */
export function SoftwarePage() {
  const loaded = usePolledJson<SoftwareSnapshot>(SOFTWARE_PATH, () => SOFTWARE_POLL_MS);
  const [refreshed, setRefreshed] = useState<SoftwareSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  // Whichever was read last: the poll's answer or Refresh's.
  const value =
    refreshed && (!loaded.value || refreshed.collectedAt >= loaded.value.collectedAt)
      ? refreshed
      : loaded.value;

  const refresh = async () => {
    setBusy(true);
    setRefreshError(null);
    const result = await postJson<SoftwareSnapshot>(`${SOFTWARE_PATH}/refresh`);
    setBusy(false);
    if (result.ok) setRefreshed(result.value);
    else setRefreshError(result.message);
  };

  return (
    <>
      <div className="page-bar">
        <h1 className="page-title">Software</h1>
        <button
          type="button"
          className="button button--quiet"
          onClick={() => void refresh()}
          disabled={busy}
          data-testid="software-refresh"
        >
          {busy ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {refreshError && (
        <p className="error" role="alert" data-testid="software-refresh-error">
          {refreshError}
        </p>
      )}
      {!value ? (
        loaded.error ? (
          <p className="error" role="alert" data-testid="software-error">
            {loaded.error}
          </p>
        ) : (
          <p className="muted" role="status">
            Loading…
          </p>
        )
      ) : (
        <Card title="Installed on the Host" testId="software">
          {value.entries.length === 0 ? (
            <p className="muted" data-testid="software-empty">
              Nothing could be read from the Host&apos;s files.
            </p>
          ) : (
            <ul className="software">
              {value.entries.map((entry) => (
                <SoftwareRow key={entry.id} entry={entry} />
              ))}
            </ul>
          )}
          <UpdatesNote updates={value.updates} />
          <p className="muted" role="status" data-testid="software-collected">
            Read from the Host&apos;s files at {formatTimestamp(value.collectedAt)}; kept for an
            hour. Docker is on the Docker page.
          </p>
        </Card>
      )}
    </>
  );
}
